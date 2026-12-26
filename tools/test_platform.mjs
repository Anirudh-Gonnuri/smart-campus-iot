// End-to-end tests over real MQTT and HTTP. T5 really waits for 150 s without network, for every device at once.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "../platform/mqtt.mjs";
import { profile } from "../catalogue.mjs";
const root = fileURLToPath(new URL("..", import.meta.url)), P = profile(JSON.parse(readFileSync(root + "package.json")).profile);
const PORT = P.campus ? 18081 : 18082, MQTT = P.campus ? 18831 : 18832, rows = [], sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.MQTT_PORT = MQTT;
const srv = spawn(process.execPath, [root + "platform/server.mjs"], { env: { ...process.env, PORT, MQTT_PORT: MQTT, DB: mkdtempSync(tmpdir() + "/iot-") + "/t.db" }, stdio: ["ignore", "ignore", "inherit"] });
let tok = {}; const call = async (m, p, b, u = "admin") => { const r = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { authorization: `Bearer ${tok[u]}` }, body: b && JSON.stringify(b) }); return { code: r.status, body: r.headers.get("content-type").includes("json") ? await r.json() : await r.text() }; };
const until = async (f, ms, step = 100) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return Date.now() - t; await sleep(step); } return -1; };
const row = (id, name, ok, note) => { rows.push([id, name, ok ? "PASS" : "FAIL", note]); console.log(`${ok ? "PASS" : "FAIL"}  ${id} ${name}: ${note}`); };
const M = (id) => P.modules.find((m) => m.id === id), state = async () => (await call("GET", "state")).body.modules, latest = async (id, k) => (await state()).find((m) => m.id === id).latest[k]?.value;
let fleet;
try {
  for (const u of ["viewer", "operator", "admin"]) await until(async () => { try { tok[u] = (await call("POST", "login", { user: u, pass: u })).body.token; return tok[u]; } catch { return false; } }, 8000);
  fleet = (await import("../platform/fleet.mjs")).startFleet({ port: MQTT }); const nets = [...fleet.clients.values()].map((x) => x.c);
  const all = async (h) => (await state()).every((m) => m.health === h);
  let t = await until(async () => (await state()).every((m) => m.health === "online" && Object.keys(m.latest).length >= Object.keys(m.metrics).length), 25000);
  row("P1", "Valid feed from every module is shown", t >= 0, `${P.modules.length} modules online with all metrics after ${(t / 1000).toFixed(1)} s`);

  const probe = new Client({ port: MQTT, id: "probe", user: "device", pass: "change-me" }); await new Promise((r) => probe.once("online", r));
  const m = P.modules[0], good = { schema_version: P.campus ? "1.0" : "2.0", ...(P.campus ? { campus_id: "CHRIST-DEMO", building_id: m.building } : { city_id: "CHRIST-SMART-CITY", domain: m.domain }), module: m.module, zone_id: m.zone, device_id: m.device, timestamp: new Date().toISOString(), metric: "temperature", value: 25, unit: P.campus ? "C" : "celsius", status: "normal" };
  const send = async (name, over, code, topic = `${m.base}/telemetry`) => {
    const d = typeof over === "string" ? over : JSON.stringify({ ...good, ...over }), n = (await call("GET", "rejected")).body.length; probe.publish(topic, d, 1);
    const ok = await until(async () => (await call("GET", "rejected")).body.length > n, 3000), got = (await call("GET", "rejected")).body[0]?.code; row("P2", name, ok >= 0 && got === code, `flagged as ${got}`);
  };
  await send("Missing required field", { unit: undefined }, "MISSING_FIELD"); await send("Malformed JSON", "{oops", "MALFORMED_JSON"); await send("Invalid timestamp", { timestamp: "yesterday" }, "BAD_TIMESTAMP");
  await send("Out-of-range value", { value: 900 }, "OUT_OF_RANGE"); await send("Wrong value type", { value: "25" }, "BAD_TYPE"); await send("Unknown module", { module: "canteen" }, "UNKNOWN_MODULE"); await send("Unknown device", { device_id: "GHOST-1" }, "UNKNOWN_DEVICE");
  await send("Device tries to send a command", { cmd: "reset" }, "NOT_AUTHORISED", `${m.base}/command`);
  const intruder = new Client({ port: MQTT, id: "intruder", user: "device", pass: "wrong" }); row("P3", "Broker login with a wrong password", await Promise.race([new Promise((r) => intruder.once("refused", () => r(true))), sleep(3000)]) === true, "connection refused"); probe.setNetwork(false);

  const set = (id, input, value) => call("POST", "command", { device: M(id).device, action: "set", input, value }, "operator"), find = async (id, type) => (await call("GET", "alerts")).body.find((a) => a.device === M(id).device && a.type === type);
  await set("1.6", "gas", 700); t = await until(async () => (await find("1.6", "safety_alarm"))?.cleared === null, 5000, 25); const al = await find("1.6", "safety_alarm");
  row("P4", "Alert has the right source, time and severity", t >= 0 && al.severity === "critical" && Math.abs(Date.now() - al.ts) < 6000, `${al?.device}, ${al?.severity}, on the platform ${t} ms after the command`);
  t = await until(async () => (await latest("1.2", "gate_state")) === "open", 5000); row("P5", "Rule: safety alarm opens the parking gate", t >= 0, `gate open after ${t} ms`);
  const v = await call("POST", "ack", { id: al.id }, "viewer"), o = await call("POST", "ack", { id: al.id }, "operator"), th = await call("POST", "param", { device: M("1.1").device, name: "fan_on_c", value: 31 }, "operator");
  row("P6", "Roles", v.code === 403 && o.body.ok && th.code === 403, `viewer acknowledge ${v.code}, operator acknowledge ${o.code}, operator threshold change ${th.code}`);
  await set("1.6", "gas", 100); await sleep(300); await call("POST", "command", { device: M("1.6").device, action: "reset" }, "operator"); t = await until(async () => (await find("1.6", "safety_alarm")).cleared, 5000); row("P7", "Remote reset clears the alarm", t >= 0, `cleared after ${t} ms; the alert stays in the history`);
  const ap = await call("POST", "param", { device: M("1.5").device, name: "collect_pct", value: 10 }); t = await until(async () => await latest("1.5", "collection_required"), 5000); row("P8", "Administrator threshold reaches the device", ap.code === 200 && t >= 0, `bin flagged at the new 10% limit after ${t} ms`);
  if (!P.campus) {
    await set("5.2", "load", 150); await set("3.3", "approach", 100); await set("3.3", "tag", 1); await set("6.3", "level", 92);
    t = await until(async () => { const r = (await call("GET", "state")).body.rules; return ["R2", "R3", "R4"].every((id) => r.find((x) => x.id === id).active); }, 5000); row("P9", "Cross-domain rules (grid, emergency, flood)", t >= 0, `R2, R3 and R4 active after ${t} ms`);
    t = await until(async () => !!(await find("3.1", "lane_closed")) && !!(await find("6.1", "rule_R3")), 5000); row("P9", "Traffic rerouted and receiving bay notified", t >= 0, `both alerts present after ${t} ms`);
  }
  const c = await call("GET", "export.csv?kind=readings"); row("P10", "CSV export", c.code === 200 && c.body.trim().split("\n").length > P.modules.reduce((n, x) => n + Object.keys(x.metrics).length, 0), `${c.body.trim().split("\n").length - 1} readings exported`);

  nets.forEach((n) => n.setNetwork(false)); const cut = Date.now(); console.log("T5: network cut for 150 s ...");
  const early = await until(() => all("offline"), 110000, 1000); t = await until(() => all("offline"), 150000 - (Date.now() - cut), 500); const at = (Date.now() - cut) / 1000;
  await sleep(Math.max(0, 150000 - (Date.now() - cut))); nets.forEach((n) => n.setNetwork(true)); const back = await until(() => all("online"), 20000);
  row("T5", `Network disconnect for 150 s, all ${P.modules.length} modules`, early < 0 && t >= 0 && back >= 0, `every node flagged offline ${at.toFixed(0)} s after the cut; all online ${(back / 1000).toFixed(1)} s after reconnecting`);
} catch (x) { row("--", "Test run", false, x.stack); }
finally { fleet?.proc.kill(); srv.kill(); }
writeFileSync(root + "evidence/platform_tests.md", `# Platform tests\n\nRun ${new Date().toISOString()} over real MQTT and HTTP on one PC. Devices are the virtual fleet (simulated sensors).\n\n| ID | Test | Result | Observation |\n|---|---|---|---|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n`);
writeFileSync(root + "evidence/platform_tests.json", JSON.stringify(rows));
const f = rows.filter((r) => r[2] !== "PASS").length; console.log(`${rows.length - f}/${rows.length} platform tests passed`); process.exit(f ? 1 : 0);
