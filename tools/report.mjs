// Builds the project report (HTML, then PDF) from catalogue.mjs and the files in evidence/.
// Run: node tools/report.mjs   (CHROME=path to a Chrome/Chromium binary for the PDF step)
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DOMAINS, profile } from "../catalogue.mjs";
import { pins, wiring } from "./generate.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const P = profile(JSON.parse(readFileSync(root + "package.json")).profile), city = !P.campus, N = P.modules.length;
const e = (s) => String(s).replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
const read = (f) => readFileSync(root + f, "utf8"), slug = (x) => `${x.id.replace(".", "_")}_${x.module}`;
const table = (head, rows, cls = "") => `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

const RULE = {
  "1.1": "Occupied and dark: light on. Occupied and above 30 °C: fan on; below 27 °C: off. Both off after 30 s without motion.",
  "1.2": "A slot is taken below 10 cm and free above 13 cm. The gate opens for 5 s only when a slot is free.",
  "1.3": "Power = V × I, energy accumulates in kWh. Above 2 A the load relay opens; it recloses below 1.5 A.",
  "1.4": "Pump starts below 20% and stops at 85%. Flow with the outlet closed for 2 s raises a leak alert.",
  "1.5": "Collection is required above 80% and clears below 75%. A hand wave opens the lid for 5 s.",
  "1.6": "Gas above 400 ppm, heat above 55 °C or the event button latches the buzzer and strobe until reset.",
  "2.1": "Vibration above 1.5 g raises a maintenance warning. Above 80 °C the motor relay is cut; restart below 60 °C.",
  "2.2": "Each arriving item is counted. Height outside 4–6 cm counts as a defect and the arm diverts it.",
  "2.3": "Exhaust on above 400 ppm, off below 300. A broken curtain or the E-stop halts the machine; restart after 3 s clear.",
  "3.1": "Green time = 5 s + 1.5 s per vehicle, at most 30 s. Empty lanes are skipped.",
  "3.2": "Speed drops from 60 to 25 cm/s in a slow zone. Brakes below 15 cm. Above 2.5 g it stops and reports a crash.",
  "3.3": "A tagged vehicle within 200 cm gets green and cross traffic gets red. Clearance time is logged.",
  "4.1": "Each zone waters below 35% and stops at 65%. Rain suspends irrigation.",
  "4.2": "Above 32 °C the vent opens and the fan runs, until 29 °C. Grow light on below 200 lux.",
  "4.3": "Below 800 ppm the pump doses in 1 s pulses up to 1000 ppm. Motion at night starts the deterrent for 10 s.",
  "5.1": "Below 20% charge the load moves to the grid. It returns to the battery above 30%.",
  "5.2": "Above 120 W the EV charger is shed, above 140 W HVAC too. The critical load always stays on.",
  "5.3": "An open line, short circuit or core above 95 °C opens the breaker and names the zone. It stays open until reset.",
  "6.1": "Cooler on above 6 °C, off below 4 °C. Outside 2–8 °C or lid open over 15 s marks the batch invalid until reset.",
  "6.2": "AQI from CPCB PM2.5 breakpoints. Alert when PM2.5 is above 60 µg/m³ or noise above 75 dBA for 60 s.",
  "6.3": "Drain pump on at 60%, off at 50%. At 85% the barrier closes and the flood alert is raised.",
};
const RULES = city
  ? [["R1", "Campus Safety alarm", "Opens the parking gate and stops the classroom fan"], ["R2", "Grid load shedding", "Dims campus lighting to 30%"], ["R3", "Emergency green corridor", "Notifies the healthcare receiving bay"], ["R4", "Flood warning", "Closes the east lane at Junction 1 and reroutes traffic"]]
  : [["R1", "Campus Safety alarm", "Opens the parking gate and stops the classroom fan"], ["R5", "Energy overload trip", "Dims classroom lighting to 30%"]];

// Real messages from the module code: start the virtual fleet, trigger one alert, keep one line of each kind.
async function samples() {
  const m = P.modules.find((x) => x.id === "1.6"), proc = spawn(root + "firmware/build/fleet", { stdio: ["pipe", "pipe", "ignore"] }), got = {}; let buf = "";
  proc.stdout.on("data", (d) => { buf += d; });
  await new Promise((r) => setTimeout(r, 2500)); proc.stdin.write(`${m.device} set gas 700\n`); await new Promise((r) => setTimeout(r, 1500)); proc.kill();
  for (const l of buf.split("\n")) { const [dev, ch, , body] = l.split("\t"); if (dev !== m.device || !body) continue; const kind = ch === "alerts" ? "Alert" : ch === "status" ? "Heartbeat" : body.includes('"gas_ppm"') ? "Normal telemetry" : null; if (kind) got[kind] ??= { topic: `${m.base}/${ch}`, body }; }
  const list = ["Normal telemetry", "Alert", "Heartbeat"].filter((k) => got[k]).map((k) => [k, got[k]]);
  if (list.length !== 3) throw new Error("could not capture all three sample messages");
  writeFileSync(root + "evidence/sample_messages.txt", "Messages printed by the module code running in the virtual fleet (simulated sensors).\n\n" + list.map(([k, v]) => `${k}\n${v.topic}\n${v.body}\n`).join("\n"));
  return list;
}

function architecture() {
  const box = (x, y, w, h, t, lines, c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${c}" stroke="#14263a"/><text x="${x + w / 2}" y="${y + 21}" text-anchor="middle" font-weight="bold">${t}</text>${lines.map((l, i) => `<text x="${x + w / 2}" y="${y + 39 + i * 15}" text-anchor="middle" font-size="11">${l}</text>`).join("")}`;
  const arrow = (d, l, x, y) => `<path d="${d}" stroke="#14263a" stroke-width="1.6" fill="none" marker-end="url(#a)"/>${l ? `<text x="${x}" y="${y}" font-size="10.5" text-anchor="middle">${l}</text>` : ""}`;
  return `<svg viewBox="0 0 860 330" font-family="Arial" font-size="13"><defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#14263a"/></marker></defs>
  ${box(10, 30, 165, 100, "Sensors", ["PIR, LDR, DHT22, NTC", "HC-SR04, MPU6050", "analog and digital inputs", "(simulated)"], "#eaf4ee")}${box(10, 200, 165, 85, "Actuators", ["LEDs, relays", "servos, buzzers"], "#fdf1e4")}
  ${box(225, 95, 165, 135, `${N} ESP32 nodes`, ["filtering, hysteresis", "local rule every 50 ms", "safe state on a fault", "24-message outbox", "automatic reconnect"], "#e7f0fb")}
  ${box(490, 30, 150, 75, "MQTT broker", ["user and password", "commands: server only"], "#efeafb")}${box(490, 140, 150, 75, "Validator", [`schema v${city ? "2.0" : "1.0"}, range`, "units, time, device"], "#efeafb")}${box(490, 250, 150, 70, "SQLite", ["readings, alerts", "rejected, audit"], "#efeafb")}
  ${box(700, 140, 150, 75, "Alerts and rules", ["120 s watchdog", "cross-module rules"], "#efeafb")}${box(700, 250, 150, 70, "Dashboard", ["live updates, roles", "charts, CSV"], "#e7f0fb")}
  ${arrow("M175 80 C200 80 200 130 223 130")}${arrow("M225 195 C200 195 200 240 177 240")}${arrow("M390 125 C430 125 440 60 488 60", "telemetry, status, alerts", 420, 50)}${arrow("M490 90 C450 90 450 180 392 180", "commands", 432, 172)}
  ${arrow("M565 105V138")}${arrow("M565 215V248")}${arrow("M640 177H698")}${arrow("M775 215V248")}${arrow("M640 285H698")}${arrow("M775 140 C775 70 720 65 642 65", "commands", 745, 62)}</svg>`;
}

const shots = existsSync(root + "evidence/screenshots") ? readdirSync(root + "evidence/screenshots") : [];
const shot = (f, cap, cls = "") => shots.includes(f) ? `<figure class="${cls}"><img src="data:image/png;base64,${readFileSync(`${root}evidence/screenshots/${f}`).toString("base64")}"><figcaption>${cap}</figcaption></figure>` : "";
const edge = JSON.parse(read("evidence/edge_tests.json")), plat = JSON.parse(read("evidence/platform_tests.json"));
const passed = (r) => r.filter((x) => x[2] === "PASS").length, res = (r) => `<b class="${r === "PASS" ? "ok" : "bad"}">${r === "PASS" ? "Pass" : "Fail"}</b>`;
const t5 = plat.find((r) => r[0] === "T5"), when = (f) => read(f).match(/Run (\S+?)T/)[1];
const bins = P.modules.filter((m) => existsSync(`${root}firmware/wokwi/${slug(m)}/firmware.bin`)).length;
const mdRows = (f) => read(f).split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Part")).map((l) => l.slice(2, -2).split(" | ").map(e));
const TESTS = { T1: ["Steady telemetry", "Every metric published at least every 15 s, no alerts"], T2: ["Threshold and alert", "Actuator responds and one QoS 1 alert is sent"], T3: ["Boundary and hysteresis", "Output switches at most once"], T4: ["Sensor disconnected", "Safe state, warning, then recovery"] };
const sample = await samples();
let n = 0; const h = (t, d) => `<h2>${++n}. ${t}${d ? ` <small>${d}</small>` : ""}</h2>`;
const D = city
  ? { team: "D1", prob: "", arch: "D2", circuit: "D3", bom: "D4", code: "D5", json: "D6", dash: "D7", test: "D8", demo: "D9" }
  : { team: "D1", prob: "D2", arch: "D3", circuit: "D4", bom: "D5", code: "D6", json: "D7", dash: "D8", test: "D9", demo: "D10" };
const bom = () => { const r = mdRows("docs/BOM.md").map((x) => [...x, ""]), k = Math.ceil(r.length / 2), t = (x) => table(["Part", "Qty", "Unit price"], x, "small"); return `<div class="two">${t(r.slice(0, k))}${t(r.slice(k))}</div>`; };
const blank = '<span class="blank">to be filled in</span>';
const figs = city ? ["2.1", "4.2", "6.3"] : P.modules.map((m) => m.id);

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${P.title} report</title><style>
@page{size:A4;margin:16mm 15mm}body{font:10.5pt/1.45 Arial,sans-serif;color:#1b1b1b;margin:0}h1{font-size:23pt;margin:0 0 4px;color:#14263a}h2{font-size:14pt;color:#14263a;margin:20px 0 6px;break-after:avoid}h2 small{font-size:9pt;color:#777;font-weight:400}h3{font-size:11pt;margin:12px 0 4px;break-after:avoid}p{margin:5px 0}ul{margin:4px 0;padding-left:20px}
table{border-collapse:collapse;width:100%;font-size:8.8pt;margin:6px 0}th,td{border:1px solid #c9d0d6;padding:3px 6px;text-align:left;vertical-align:top}th{background:#eaeff4}tr{break-inside:avoid}thead{display:table-header-group}.small{font-size:7.8pt}
figure{margin:8px 0;break-inside:avoid}img,svg{width:100%;display:block}img{border:1px solid #c9d0d6}figcaption{font-size:8.6pt;color:#555;margin-top:3px}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.two figure{margin:4px 0}.phone img{height:330px;width:auto}.wires figure{width:80%;margin:6px auto}.main{width:88%;margin:8px auto}pre{font-size:7.8pt;background:#f4f6f8;padding:6px;white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0;break-inside:avoid}
.ok{color:#006c10}.bad{color:#b3261e}.blank{color:#8a4b00;background:#fff3dc;padding:0 4px}.note{border:1px solid #d6a23a;background:#fffaf0;padding:7px 10px;margin:10px 0}.page{break-before:page}</style>
<h1>${P.title}</h1><p>${city ? "Integrated IoT-based urban and campus automation, version 2.0 (major project)" : "Integrated IoT-based campus management system, version 1.0"}<br>MCA, Internet of Things. CHRIST (Deemed to be University)</p>
<div class="note"><b>Simulated prototype.</b> No physical hardware was used. The sensor values are simulated: a "virtual fleet" compiles the same C++ module code that goes on the ESP32, runs it on a PC, and connects each device to the platform over real MQTT.</div>
${h("Team and modules", D.team)}${table(["Member", "Register no.", "Modules and contribution"], [["Anirudh G", "2547111", blank], ["Ahanya", blank, blank], ["Nayana Benny", blank, blank]])}
<p>The project covers ${city ? "all 21 modules in the six domains" : "all six campus modules"}: ${city ? Object.entries(DOMAINS).map(([k, t]) => `<b>${e(t)}</b> (${P.modules.filter((m) => m.domain === k).map((m) => e(m.title)).join("; ")})`).join(", ") : P.modules.map((m) => e(m.title)).join(", ")}.</p>
${city ? `<h3>Milestones from the brief</h3>${table(["Week", "Phase"], [["1", "Architecture and schema"], ["2", "Pin maps and sensor calibration"], ["3", "Closed-loop edge logic"], ["4", "Broker and ingestion"], ["5", "Dashboard and cross-domain rules"], ["6", "Testing, report and demonstration"]])}` : ""}
${h("Problem and objectives", D.prob)}<p>${city ? "City services such as traffic, power, drainage and health logistics usually run as separate systems. An event in one, for example a flood, matters to the others, but they cannot see it." : "Classrooms, parking, energy, water, waste and safety on a campus usually run as separate systems, so nobody has one view of what is happening."} This project connects them through one message format, one platform and one dashboard.</p>
<ul><li>Run each module's control rule on the device, so it keeps working without the network.</li><li>Publish every reading in the common JSON schema over MQTT.</li><li>Check, store and display the data, with alerts, device health and history.</li><li>Let an event in one module trigger an action in another.</li><li>Test normal operation, thresholds, boundaries, sensor faults and network loss.</li></ul>
${h("Architecture", D.arch)}<figure>${architecture()}<figcaption>Data and command flow. Control rules run on the device; the platform adds storage, alerts and cross-module rules.</figcaption></figure>
<ul><li><b>Edge:</b> one firmware project; a build flag selects the module. Network code runs on the second core so it never delays control.</li><li><b>Transport:</b> MQTT 3.1.1. Alerts use QoS 1. Readings go out every 10 s and at once when a state changes; heartbeats every 30 s.</li><li><b>Platform:</b> one Node.js process holds a small embedded MQTT broker, the validator, SQLite storage, the rules and the web API.</li><li><b>Dashboard:</b> a responsive web page that receives live updates.</li></ul>
${h("Modules and edge logic", D.code)}<p>Every threshold has separate on and off points, or a latch, so outputs do not chatter. If a sensor fails, the module goes to a safe state and raises a warning.${bins === N ? ` The firmware for all ${N} modules compiles for the ESP32, and the binaries are included.` : ""} One module (${P.campus ? "Campus Safety" : "Transformer &amp; Line Fault Isolator"}) was also run on a simulated ESP32 in Wokwi: it booted, raised its alert, and recovered from a sensor fault. Test values were typed on the serial console, and that run was not connected to the platform (log in <code>evidence/</code>).</p>
${table(["Module", "Inputs", "Outputs", "Rule on the device", "Metrics"], P.modules.map((m) => [`<b>${m.id}</b> ${e(m.title)}`, m.inputs.map((i) => e(i[3].replace(/ \(pot\)| \(potentiometer\)/, ""))).join(", "), m.id === "3.1" ? "Red, yellow and green for four lanes" : m.id === "1.2" ? "Red and green LED per slot, entry gate" : m.outputs.map((o) => e(o[2])).join(", "), e(RULE[m.id]), Object.keys(m.metrics).join(", ").replaceAll("_", "_<wbr>")]), "small")}
${h("Circuits and pin mapping", D.circuit)}<p>${city ? "Three example circuits are shown here. All 21 drawings are in <code>docs/wiring</code>, and the" : "The"} full pin map is in the appendix. Analog inputs use ADC1 pins, which work while Wi-Fi is on. Analog sensors with no simulator part are represented by a potentiometer. All circuits are low voltage; none connects to mains. On real hardware the 5 V echo pin of the HC-SR04 needs a voltage divider.</p>
<div class="wires">${figs.map((id) => { const m = P.modules.find((x) => x.id === id); return `<figure>${wiring(m)}<figcaption>${m.id} ${e(m.title)}</figcaption></figure>`; }).join("")}</div>
${h("Bill of materials", D.bom)}<p>Quantities for a full hardware build. Ratings: ESP32 logic is 3.3 V; servos, relays, PIR and HC-SR04 run from 5 V. Prices are not filled in.</p>${bom()}
${h("Topics and message format", D.json)}<p>Topics follow <code>${city ? "christ-smart-city/v2/{domain}/{module}/{zone_id}/{device_id}" : "christ-smart-campus/v1/{module}/{building}/{device_id}"}/{channel}</code>, where the channel is telemetry, status, alerts or command. The messages below were printed by the module code. Metrics that repeat per slot, lane or zone add an optional <code>tags.index</code>.</p>
${sample.map(([k, v]) => `<h3>${k}</h3><pre>${e(v.topic)}\n${e(v.body)}</pre>`).join("")}
<p>The validator rejects and logs malformed JSON, missing or unknown fields, unknown modules or devices, wrong units or types, bad timestamps and out-of-range values.</p>
${h("Dashboard", D.dash)}<p>It shows live values with units and update times, device health, charts, alerts with acknowledgement, a zone filter, rejected messages, an audit log and CSV export. Three demo roles are simulated: a viewer can only read, an operator can also acknowledge alerts and send test inputs, and an administrator can also change thresholds and disable devices.</p>
${shot("1_overview.png", city ? "City overview with alerts triggered for the demonstration" : "Campus overview with safety and low-water alerts triggered for the demonstration", "main")}
<div class="two">${city ? shot("4_traffic.png", "Vehicles and Traffic domain") + shot("8_module_detail.png", "Module detail: load shedding") + shot("9_alerts.png", "Alert console") + shot("10_devices.png", "Devices, rejected messages and audit log") : shot("3_parking.png", "Parking with slot map") + shot("5_water.png", "Water module") + shot("7_safety.png", "Safety module") + shot("8_alerts.png", "Alert list") + shot("10_mobile.png", "Mobile layout", "phone")}</div>
${h("Rules between modules")}${table(["Rule", "Trigger", "Action"], RULES)}<p>Each rule releases its action when the trigger clears. Both events go to the audit log.</p>
${h("Tests and results", D.test)}<p><b>Edge tests:</b> ${passed(edge)} of ${edge.length} passed (${when("evidence/edge_tests.md")}). They run the firmware's module code on a PC with a virtual clock, so "5 minutes" is simulated time. <b>Platform tests:</b> ${passed(plat)} of ${plat.length} passed (${when("evidence/platform_tests.md")}). They use real MQTT and HTTP on one PC; the network-loss test waits a real 150 s.</p>
${table(["Test", "Scenario", "Expected", "Result"], [...Object.entries(TESTS).map(([k, [a, b]]) => { const r = edge.filter((x) => x[1] === k); return [k, a, b, `${passed(r)} of ${r.length} modules passed`]; }), ["T5", "Network lost for 150 s", "Offline after 120 s, then automatic recovery", t5 ? `${res(t5[2])}: ${e(t5[3])}` : "Not run"]])}
<h3>Platform tests</h3>${table(["ID", "Test", "Result", "Observed"], plat.filter((r) => r[0] !== "T5").map((r) => [r[0], e(r[1]), res(r[2]), e(r[3])]), "small")}<p>Testing found one design fault: an administrator could save an "on" threshold on the wrong side of its "off" threshold, which reversed the rule. The switching functions were changed so that this cannot happen. Per-module results are in the appendix.</p>
${h("Security and safety")}<ul><li>Devices log in to the broker with a password and may not publish commands; only the platform can.</li><li>Operator and administrator actions need a signed-in role and are recorded.</li><li>Network and broker settings are kept in a file that is not part of the source; an example is provided.</li><li>No personal data, number plates or cameras are used. This is not a certified safety system.</li></ul>
${h("Limitations")}<ul><li>Sensors are simulated and nothing was tested on physical boards, so real noise, wiring faults and calibration are untested.</li><li>All devices share one broker password, and traffic is not encrypted. A real deployment needs per-device credentials and TLS.</li><li>The broker is a small embedded one meant for a demo.</li><li>The ESP32 library publishes QoS 1 alerts without resending them if the acknowledgement is lost.</li><li>Accounts are fixed demo users.</li></ul>
${h("Future work")}<ul><li>Build ${city ? "one module per domain" : "the modules"} on real ESP32 boards and calibrate the sensors.</li><li>Move to Mosquitto with TLS and per-device passwords.</li><li>Add email or phone notifications for critical alerts.</li><li>Use the stored history to predict bin collection, water use and peak load.</li></ul>
${h("Running the demonstration", D.demo)}<p>With Node.js 22.13 or later and g++ installed, run <code>npm start</code> in the project folder and open http://localhost:8080. Sign in as <code>operator</code> (password <code>operator</code>).</p>
<ol><li>Show the overview with all ${N} devices online.</li><li>Open Campus Safety, set the gas input to 700 and show the critical alert.</li><li>Show the parking gate opening through rule R1.</li><li>Set gas back to 100, reset the latch and acknowledge the alert.</li><li>${city ? "Set the drain level to 92 and show Junction 1 closing its east lane." : "Set the water tank level to 12 and show the pump start."}</li><li>Disconnect a sensor and show the fault warning.</li></ol>
<div class="page"></div><h2>Appendix A. Pin map</h2>${table(["Module", "Inputs (GPIO)", "Outputs (GPIO)"], P.modules.map((m) => { const l = (d) => pins(m).filter((x) => x.dir === d).map((x) => `${e(x.label.replace(/ \(pot\)| \(potentiometer\)/, ""))}: ${x.p}${x.p2 ? "/" + x.p2 : ""}`).join(", "); return [`<b>${m.id}</b> ${e(m.title)}<br>${m.device}`, l("in"), l("out")]; }), "small")}<p>Two numbers mean trigger/echo for the HC-SR04 and SDA/SCL for the MPU6050.</p>
<h2>Appendix B. Edge test results per module</h2>${table(["Module", "Test", "Result", "Observed"], edge.map((r) => [`${r[0]} ${e(P.modules.find((m) => m.id === r[0]).title)}`, r[1], res(r[2]), e(r[3])]), "small")}</html>`;

writeFileSync(root + "docs/REPORT.html", html);
if (process.env.CHROME) {
  const pdf = `${root}Report_${city ? "SmartCity" : "SmartCampus"}.pdf`;
  execFileSync(process.env.CHROME, ["--headless", "--no-sandbox", "--no-pdf-header-footer", `--print-to-pdf=${pdf}`, pathToFileURL(root + "docs/REPORT.html").href], { stdio: "ignore" });
  console.log("wrote", pdf);
} else console.log("wrote docs/REPORT.html (set CHROME to also create the PDF)");
