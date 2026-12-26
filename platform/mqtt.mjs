// Minimal MQTT 3.1.1 broker and client on node:net, so the demo needs no installs. Supports CONNECT with
// user/password, PUBLISH QoS 0/1, SUBSCRIBE with + and #, and PING. Any standard client can connect.
import net from "node:net";
import { EventEmitter } from "node:events";

const str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
function packet(head, ...parts) {
  const body = Buffer.concat(parts), len = []; let n = body.length;
  do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; len.push(b); } while (n);
  return Buffer.concat([Buffer.from([head, ...len]), body]);
}
const u16 = (n) => Buffer.from([n >> 8, n & 255]);

function onPackets(sock, cb) {
  let buf = Buffer.alloc(0);
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      let len = 0, mul = 1, i = 1, b;
      do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128 && i < 5);
      if (len > 65536) return sock.destroy();  // nothing in this system is that large
      if (buf.length < i + len) return;
      const p = { type: buf[0] >> 4, flags: buf[0] & 15, body: buf.subarray(i, i + len) };
      buf = buf.subarray(i + len);
      try { cb(p); } catch { return sock.destroy(); }
    }
  });
}
const readStr = (b, o) => { const n = b.readUInt16BE(o); if (o + 2 + n > b.length) throw new Error("short packet"); return [b.toString("utf8", o + 2, o + 2 + n), o + 2 + n]; };
function readPublish(p) {
  const qos = (p.flags >> 1) & 3; let [topic, o] = readStr(p.body, 0), id = 0;
  if (qos) { id = p.body.readUInt16BE(o); o += 2; }
  return { topic, qos, id, payload: Buffer.from(p.body.subarray(o)) };
}
export const matches = (filter, topic) => {
  const f = filter.split("/"), t = topic.split("/");
  for (let i = 0; i < f.length; i++) { if (f[i] === "#") return true; if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false; }
  return f.length === t.length;
};

/** Emits "message" ({topic, payload, qos, client}). `auth(user, pass)`; `mayPublish(user, topic)` is the ACL. */
export class Broker extends EventEmitter {
  clients = new Set();
  constructor({ auth, mayPublish }) { super(); this.auth = auth; this.mayPublish = mayPublish; }
  listen(port, host) { return new Promise((ok, bad) => { this.server = net.createServer((s) => this.#accept(s)).once("error", bad).listen(port, host, ok); }); }
  publish(topic, payload, qos = 0) {
    for (const c of this.clients) if (c.subs.some((f) => matches(f, topic))) {
      c.pid = (c.pid % 65535) + 1;
      c.sock.write(packet(0x30 | (qos << 1), str(topic), ...(qos ? [u16(c.pid)] : []), Buffer.from(payload)));
    }
  }
  #accept(sock) {
    const c = { sock, subs: [], id: null, user: null, pid: 0 };
    sock.setTimeout(120000, () => sock.destroy()); sock.on("error", () => {}); sock.on("close", () => this.clients.delete(c));
    onPackets(sock, (p) => {
      if (p.type === 1) {
        let [, o] = readStr(p.body, 0); const flags = p.body[o + 1]; o += 4; let will, user = "", pass = "";
        [c.id, o] = readStr(p.body, o);
        if (flags & 4) { [will, o] = readStr(p.body, o); [will, o] = readStr(p.body, o); }
        if (flags & 128) [user, o] = readStr(p.body, o);
        if (flags & 64) [pass, o] = readStr(p.body, o);
        const ok = this.auth(user, pass); sock.write(packet(0x20, Buffer.from([0, ok ? 0 : 5])));
        if (!ok) return sock.end();
        c.user = user; this.clients.add(c); return;
      }
      if (c.user === null) return sock.destroy();
      if (p.type === 3) {
        const m = readPublish(p);
        if (m.qos === 1) sock.write(packet(0x40, u16(m.id)));
        if (!this.mayPublish(c.user, m.topic)) return this.emit("denied", { topic: m.topic, client: c.id });
        this.publish(m.topic, m.payload, Math.min(m.qos, 1)); this.emit("message", { ...m, client: c.id });
      } else if (p.type === 8) {
        const id = p.body.readUInt16BE(0), codes = []; let o = 2, f;
        while (o < p.body.length) { [f, o] = readStr(p.body, o); codes.push(Math.min(p.body[o++], 1)); c.subs.push(f); }
        sock.write(packet(0x90, u16(id), Buffer.from(codes)));
      } else if (p.type === 12) sock.write(Buffer.from([0xd0, 0]));
      else if (p.type === 14) sock.end();
    });
  }
}

/** Auto-reconnecting client. QoS 1 messages are kept until acknowledged and resent after a reconnect. */
export class Client extends EventEmitter {
  online = false; enabled = true; queue = []; pid = 0; unacked = new Map();
  constructor({ host = "127.0.0.1", port = 1883, id, user, pass, subs = [] }) { super(); Object.assign(this, { host, port, id, user, pass, subs }); this.#open(); this.ping = setInterval(() => this.online && this.sock.write(Buffer.from([0xc0, 0])), 30000); }
  #open() {
    if (!this.enabled) return;
    const s = (this.sock = net.connect(this.port, this.host)); s.on("error", () => {});
    s.on("connect", () => s.write(packet(0x10, str("MQTT"), Buffer.from([4, 0xc2, 0, 60]), str(this.id), str(this.user), str(this.pass))));
    s.on("close", () => { const was = this.online; this.online = false; if (was) this.emit("offline"); if (this.enabled) setTimeout(() => this.#open(), 1000); });
    onPackets(s, (p) => {
      if (p.type === 2) {
        if (p.body[1]) { this.enabled = false; this.emit("refused", p.body[1]); return s.destroy(); }
        this.online = true; this.emit("online");
        if (this.subs.length) s.write(packet(0x82, u16(65535), ...this.subs.flatMap((t) => [str(t), Buffer.from([1])])));
        for (const b of this.unacked.values()) s.write(b);
        for (const q of this.queue.splice(0)) this.publish(...q);
      } else if (p.type === 4) this.unacked.delete(p.body.readUInt16BE(0));
      else if (p.type === 3) { const m = readPublish(p); if (m.qos) s.write(packet(0x40, u16(m.id))); this.emit("message", m); }
    });
  }
  publish(topic, payload, qos = 0) {
    if (!this.online) { this.queue.push([topic, payload, qos]); if (this.queue.length > 40) this.queue.shift(); return; }
    if (!qos) return void this.sock.write(packet(0x30, str(topic), Buffer.from(payload)));
    this.pid = (this.pid % 65534) + 1; const b = packet(0x32, str(topic), u16(this.pid), Buffer.from(payload));
    this.unacked.set(this.pid, b); this.sock.write(b);
  }
  setNetwork(on) { this.enabled = on; if (on) this.#open(); else this.sock.destroy(); }
}
