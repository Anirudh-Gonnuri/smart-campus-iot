// City/Campus platform in one process: MQTT broker, validation, SQLite storage, alerts, rules, REST API, live dashboard.
// Start: npm start   (PROFILE=campus|city, PORT, MQTT_PORT, HOST, DB, DEVICE_PASS, *_PASS)
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { DOMAINS, profile } from "../catalogue.mjs";
import { Broker } from "./mqtt.mjs";
import { makeValidator } from "./validate.mjs";

const env = process.env;
const here = fileURLToPath(new URL(".", import.meta.url));
const P = profile(env.PROFILE ?? JSON.parse(readFileSync(here + "../package.json")).profile);
const PORT = +(env.PORT ?? 8080), MQTT_PORT = +(env.MQTT_PORT ?? 1883), HOST = env.HOST ?? "127.0.0.1";
const DEVICE_PASS = env.DEVICE_PASS ?? "change-me";
const OFFLINE_MS = 120_000, STALE_MS = 60_000;
// Demo accounts (role simulation, as the brief allows). Override the passwords through the environment.
const USERS = {
  viewer: { role: "viewer", pass: env.VIEWER_PASS ?? "viewer" },
  operator: { role: "operator", pass: env.OPERATOR_PASS ?? "operator" },
  admin: { role: "admin", pass: env.ADMIN_PASS ?? "admin" },
};
const RANK = { viewer: 0, operator: 1, admin: 2 };

// ── storage ──
if (!env.DB) mkdirSync(here + "data", { recursive: true });
const db = new DatabaseSync(env.DB ?? `${here}data/${P.name}.db`);
db.exec(`PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF;
CREATE TABLE IF NOT EXISTS readings(id INTEGER PRIMARY KEY, ts INTEGER, device TEXT, metric TEXT, idx INTEGER, value, unit TEXT, status TEXT);
CREATE INDEX IF NOT EXISTS readings_i ON readings(device, metric, ts);
CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY, ts INTEGER, device TEXT, type TEXT, severity TEXT, message TEXT, cleared INTEGER, acked INTEGER, acked_by TEXT);
CREATE TABLE IF NOT EXISTS rejected(id INTEGER PRIMARY KEY, ts INTEGER, topic TEXT, code TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT);
CREATE TABLE IF NOT EXISTS params(device TEXT, name TEXT, value REAL, PRIMARY KEY(device, name));
CREATE TABLE IF NOT EXISTS disabled(device TEXT PRIMARY KEY);`);
const q = {
  reading: db.prepare("INSERT INTO readings(ts,device,metric,idx,value,unit,status) VALUES(?,?,?,?,?,?,?)"),
  raise: db.prepare("INSERT INTO alerts(ts,device,type,severity,message) VALUES(?,?,?,?,?)"),
  open: db.prepare("SELECT id FROM alerts WHERE device=? AND type=? AND cleared IS NULL"),
  clear: db.prepare("UPDATE alerts SET cleared=? WHERE device=? AND type=? AND cleared IS NULL"),
  alerts: db.prepare("SELECT * FROM alerts ORDER BY id DESC LIMIT ?"),
  reject: db.prepare("INSERT INTO rejected(ts,topic,code,detail) VALUES(?,?,?,?)"),
  audit: db.prepare("INSERT INTO audit(ts,actor,action) VALUES(?,?,?)"),
};
const byDevice = new Map(P.modules.map((m) => [m.device, m]));
const byId = new Map(P.modules.map((m) => [m.id, m]));
const disabled = new Set(db.prepare("SELECT device FROM disabled").all().map((r) => r.device));
const params = new Map(P.modules.map((m) => [m.device, { ...m.params }]));
for (const r of db.prepare("SELECT * FROM params").all()) if (params.has(r.device)) params.get(r.device)[r.name] = r.value;
const state = new Map(P.modules.map((m) => [m.device, { seen: 0, health: "offline", latest: {} }]));

// ── live updates ──
const streams = new Set();
const push = (event, data) => { for (const s of streams) s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
const audit = (actor, action) => { q.audit.run(Date.now(), actor, action); push("audit", { ts: Date.now(), actor, action }); };

// ── alerts and commands ──
function raise(device, type, severity, message) {
  if (q.open.get(device, type)) return;
  q.raise.run(Date.now(), device, type, severity, message); push("alerts", {});
}
function clear(device, type) { if (q.clear.run(Date.now(), device, type).changes) push("alerts", {}); }
const command = (device, line) => broker.publish(`${byDevice.get(device).base}/command`, JSON.stringify({ cmd: line }), 1);

// ── cross-module rules: [trigger, condition, on, off, description] ──
const RULES = [
  { id: "R1", when: ["1.6", "alarm_active"], test: (v) => v === true, text: "Campus Safety alarm → open the parking gate and stop the classroom fan",
    on: [["1.2", "param gate_force 1"], ["1.1", "param fan_inhibit 1"]], off: [["1.2", "param gate_force 0"], ["1.1", "param fan_inhibit 0"]] },
  { id: "R2", when: ["5.2", "shed_stage"], test: (v) => v >= 1, text: "Grid load shedding → dim non-essential campus lighting to 30%",
    on: [["1.1", "param eco_dim 1"]], off: [["1.1", "param eco_dim 0"]] },
  { id: "R3", when: ["3.3", "corridor_preempted"], test: (v) => v === true, text: "Emergency green corridor → notify the healthcare receiving bay",
    on: [["6.1", null, "Emergency vehicle inbound: prepare the receiving bay"]], off: [["6.1", null]] },
  { id: "R4", when: ["6.3", "flood_alert_level"], test: (v) => v >= 2, text: "Flood warning → close the east lane at Junction 1 and reroute traffic",
    on: [["3.1", "param closed_lane 2"]], off: [["3.1", "param closed_lane 0"]] },
  ...(P.campus ? [{ id: "R5", when: ["1.3", "load_on"], test: (v) => v === false, text: "Energy overload trip → dim classroom lighting to 30%", on: [["1.1", "param eco_dim 1"]], off: [["1.1", "param eco_dim 0"]] }] : []),
].filter((r) => byId.has(r.when[0]) && r.on.every(([id]) => byId.has(id))).map((r) => ({ ...r, active: false }));
function runRules(m, metric, value) {
  for (const r of RULES) if (r.when[0] === m.id && r.when[1] === metric && r.test(value) !== r.active) {
    r.active = !r.active;
    for (const [id, line, note] of r.active ? r.on : r.off) {
      const dev = byId.get(id).device;
      if (line) command(dev, line); else if (r.active) raise(dev, `rule_${r.id}`, "warning", note); else clear(dev, `rule_${r.id}`);
    }
    audit("rule engine", `${r.id} ${r.active ? "activated" : "released"}: ${r.text}`); push("rules", {});
  }
}

// ── ingestion ──
const validate = makeValidator(P);
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const broker = new Broker({
  auth: (u, p) => u === "device" && same(p, DEVICE_PASS),
  mayPublish: (_u, topic) => !topic.endsWith("/command"),  // only the platform may send commands
});
broker.on("denied", ({ topic }) => { q.reject.run(Date.now(), topic, "NOT_AUTHORISED", "devices may not publish commands"); push("rejected", {}); });
broker.on("message", ({ topic, payload }) => {
  const r = validate(topic, payload), now = Date.now();
  if (r.ok && disabled.has(r.data.device_id)) return;
  if (!r.ok) { q.reject.run(now, topic.slice(0, 200), r.code, r.detail.slice(0, 200)); push("rejected", {}); return; }
  const d = r.data, s = state.get(d.device_id), first = s.health !== "online";
  s.seen = now;
  if (first) {
    if (s.health === "offline") { clear(d.device_id, "device_offline"); for (const [k, v] of Object.entries(params.get(d.device_id))) if (v !== r.module.params[k]) command(d.device_id, `param ${k} ${v}`); }
    s.health = "online"; push("health", { device: d.device_id, health: "online", seen: now });
  }
  if (r.channel === "telemetry") {
    const idx = Number.isInteger(d.tags?.index) ? d.tags.index : 0, key = idx ? `${d.metric}#${idx}` : d.metric;
    s.latest[key] = { value: d.value, unit: d.unit, status: d.status, ts: now };
    q.reading.run(now, d.device_id, d.metric, idx, typeof d.value === "boolean" ? +d.value : d.value, d.unit, d.status);
    push("reading", { device: d.device_id, key, ...s.latest[key] }); runRules(r.module, d.metric, d.value);
  } else if (r.channel === "alerts") {
    if (d.value) raise(d.device_id, d.metric, d.status === "critical" ? "critical" : "warning", String(d.message ?? d.metric).slice(0, 200)); else clear(d.device_id, d.metric);
  }
});
setInterval(() => {  // stale-node watchdog
  for (const [device, s] of state) {
    if (!s.seen || disabled.has(device)) continue;
    const age = Date.now() - s.seen, h = age > OFFLINE_MS ? "offline" : age > STALE_MS ? "stale" : "online";
    if (h === s.health) continue;
    s.health = h; push("health", { device, health: h, seen: s.seen });
    if (h === "offline") raise(device, "device_offline", "warning", "No heartbeat for more than 120 s");
  }
}, 1000);
setInterval(() => db.prepare("DELETE FROM readings WHERE ts < ?").run(Date.now() - 7 * 864e5), 3600e3);

// ── HTTP API ──
const sessions = new Map();
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, bad) => { let b = ""; req.on("data", (c) => { b += c; if (b.length > 4096) { bad(new Error("too large")); req.destroy(); } }).on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); });
const csv = (rows) => { if (!rows.length) return "no data\n"; const k = Object.keys(rows[0]), c = (v) => { let s = v === null ? "" : String(v); if (typeof v === "string" && /^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; }; return [k.join(","), ...rows.map((r) => k.map((x) => c(r[x])).join(","))].join("\n") + "\n"; };
const iso = (r) => { for (const k of ["ts", "cleared", "acked"]) if (r[k]) r[k] = new Date(r[k]).toISOString(); return r; };
const snapshot = () => ({
  profile: P.name, title: P.title, domains: DOMAINS, rules: RULES.map(({ id, text, active }) => ({ id, text, active })),
  modules: P.modules.map((m) => ({ id: m.id, domain: m.domain, module: m.module, title: m.title, zone: m.zone, building: m.building, device: m.device, base: m.base, metrics: m.metrics, inputs: m.inputs.map(([name, kind, , label]) => ({ name, kind, label })), params: params.get(m.device), enabled: !disabled.has(m.device), ...state.get(m.device) })),
});
const routes = {
  "GET /api/state": ["viewer", () => snapshot()],
  "GET /api/alerts": ["viewer", () => q.alerts.all(200)],
  "GET /api/rejected": ["viewer", () => db.prepare("SELECT * FROM rejected ORDER BY id DESC LIMIT 100").all()],
  "GET /api/audit": ["viewer", () => db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100").all()],
  "GET /api/history": ["viewer", (_b, u) => db.prepare("SELECT ts, value FROM (SELECT ts, value FROM readings WHERE device=? AND metric=? AND idx=? AND ts>? ORDER BY ts DESC LIMIT 500) ORDER BY ts").all(u.get("device") ?? "", u.get("metric") ?? "", +(u.get("idx") ?? 0), Date.now() - 36e5)],
  "POST /api/ack": ["operator", (b, _u, who) => { const n = db.prepare("UPDATE alerts SET acked=?, acked_by=? WHERE id=? AND acked IS NULL").run(Date.now(), who, +b.id || 0).changes; if (n) { audit(who, `acknowledged alert #${+b.id}`); push("alerts", {}); } return { ok: !!n }; }],
  "POST /api/command": ["operator", (b, _u, who) => {
    const m = byDevice.get(b.device), v = Number(b.value), known = m?.inputs.some((i) => i[0] === b.input);
    const line = b.action === "reset" ? "reset" : b.action === "auto" ? "auto all" : known && b.action === "fault" ? `fault ${b.input}` : known && b.action === "set" && Number.isFinite(v) ? `set ${b.input} ${v}` : null;
    if (!m || !line) return { error: "unknown device, input or action" };
    command(m.device, line); audit(who, `${m.device}: ${line}`); return { ok: true };
  }],
  "POST /api/param": ["admin", (b, _u, who) => {
    const p = params.get(b.device), v = Number(b.value);
    if (!p || !Object.hasOwn(p, b.name) || b.value === "" || !Number.isFinite(v)) return { error: "unknown threshold or bad value" };
    p[b.name] = v; db.prepare("INSERT OR REPLACE INTO params VALUES(?,?,?)").run(b.device, b.name, v); command(b.device, `param ${b.name} ${v}`); audit(who, `${b.device}: ${b.name} = ${v}`); return { ok: true };
  }],
  "POST /api/device": ["admin", (b, _u, who) => {
    if (!byDevice.has(b.device)) return { error: "unknown device" };
    if (b.enabled) { disabled.delete(b.device); db.prepare("DELETE FROM disabled WHERE device=?").run(b.device); } else { disabled.add(b.device); db.prepare("INSERT OR IGNORE INTO disabled VALUES(?)").run(b.device); }
    audit(who, `${b.device} ${b.enabled ? "enabled" : "disabled"}`); push("health", {}); return { ok: true };
  }],
};
const page = readFileSync(here + "public/index.html");
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), key = `${req.method} ${url.pathname}`;
  if (key === "GET /") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  try {
    if (key === "POST /api/login") {
      const b = await readBody(req), u = Object.hasOwn(USERS, b.user ?? "") ? USERS[b.user] : null;
      if (!u || !same(String(b.pass ?? ""), u.pass)) return json(res, 401, { error: "Wrong user name or password" });
      const t = randomBytes(24).toString("hex"); sessions.set(t, { user: b.user, role: u.role }); return json(res, 200, { token: t, role: u.role, user: b.user });
    }
    const who = sessions.get((req.headers.authorization ?? "").replace("Bearer ", "") || url.searchParams.get("token"));
    if (!who) return json(res, 401, { error: "Sign in first" });
    if (key === "GET /api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }).write("retry: 2000\n\n");
      streams.add(res); const beat = setInterval(() => res.write(": keep-alive\n\n"), 15000); req.on("close", () => { streams.delete(res); clearInterval(beat); }); return;
    }
    if (key === "GET /api/export.csv") {
      const kind = url.searchParams.get("kind"), rows = kind === "alerts" ? q.alerts.all(5000) : db.prepare("SELECT ts,device,metric,idx,value,unit,status FROM readings WHERE ts>? ORDER BY ts DESC LIMIT 20000").all(Date.now() - 36e5);
      return res.writeHead(200, { "content-type": "text/csv", "content-disposition": `attachment; filename="${P.name}-${kind === "alerts" ? "alerts" : "readings"}.csv"` }).end(csv(rows.map(iso)));
    }
    const r = Object.hasOwn(routes, key) ? routes[key] : null; if (!r) return json(res, 404, { error: "Not found" });
    if (RANK[who.role] < RANK[r[0]]) return json(res, 403, { error: `Needs the ${r[0]} role` });
    const out = r[1](req.method === "POST" ? (await readBody(req)) ?? {} : {}, url.searchParams, who.user);
    json(res, out.error ? 400 : 200, out);
  } catch { if (!res.headersSent) json(res, 400, { error: "Bad request" }); }
}).listen(PORT, HOST, () => console.log(`${P.title}: dashboard http://localhost:${PORT}`));
await broker.listen(MQTT_PORT, HOST);
console.log(`MQTT broker on ${HOST}:${MQTT_PORT}, ${P.modules.length} modules expected`);
