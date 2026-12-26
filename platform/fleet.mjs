// Runs the virtual fleet (real edge logic, simulated sensors) and gives each device its own MQTT connection.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { profile } from "../catalogue.mjs";
import { Client } from "./mqtt.mjs";

export function startFleet({ port = +(process.env.MQTT_PORT ?? 1883), only } = {}) {
  const root = fileURLToPath(new URL("..", import.meta.url)), src = root + "firmware/src/", bin = root + "firmware/build/fleet";
  const P = profile(process.env.PROFILE ?? JSON.parse(readFileSync(root + "package.json")).profile);
  const files = ["fleet_main.cpp", "modules.cpp", "node.h", "board_gen.h"].map((f) => src + f);
  if (!existsSync(bin) || files.some((f) => statSync(f).mtimeMs > statSync(bin).mtimeMs)) {
    console.log("Compiling the virtual fleet..."); mkdirSync(root + "firmware/build", { recursive: true });
    execFileSync("g++", ["-std=c++17", "-O1", "-o", bin, files[0], files[1]], { stdio: "inherit" });
  }
  const proc = spawn(bin, { stdio: ["pipe", "pipe", "inherit"] }), clients = new Map();
  for (const m of P.modules) {
    if (only && !only.includes(m.id)) continue;
    const c = new Client({ port, id: m.device, user: "device", pass: process.env.DEVICE_PASS ?? "change-me", subs: [`${m.base}/command`] });
    c.on("message", ({ payload }) => { try { const { cmd } = JSON.parse(payload); if (typeof cmd === "string" && /^[\w .-]+$/.test(cmd)) proc.stdin.write(`${m.device} ${cmd}\n`); } catch { /* ignore a malformed command */ } });
    c.on("refused", () => console.error(`${m.device}: broker refused the login`));
    clients.set(m.device, { c, base: m.base });
  }
  createInterface({ input: proc.stdout }).on("line", (l) => {
    const [dev, ch, qos, body] = l.split("\t"), t = clients.get(dev); if (t) t.c.publish(`${t.base}/${ch}`, body, +qos);
  });
  console.log(`Virtual fleet: ${clients.size} devices (SIMULATED sensors)`);
  return { proc, clients };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) startFleet();
