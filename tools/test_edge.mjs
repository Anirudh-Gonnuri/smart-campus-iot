// Compiles and runs T1-T4 for every module, then checks every T1 message against the platform's own validator.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { profile } from "../catalogue.mjs";
import { makeValidator } from "../platform/validate.mjs";
const root = fileURLToPath(new URL("..", import.meta.url)), fw = root + "firmware/";
mkdirSync(fw + "build", { recursive: true }); mkdirSync(root + "evidence", { recursive: true });
execFileSync("g++", ["-std=c++17", "-O1", "-Wall", "-o", fw + "build/edge_tests", fw + "src/edge_tests.cpp", fw + "src/modules.cpp"], { stdio: "inherit" });
const P = profile(JSON.parse(readFileSync(root + "package.json")).profile), check = makeValidator(P);
const run = spawnSync(fw + "build/edge_tests", [fw + "build/t1.log"], { encoding: "utf8" }), rows = run.stdout.trim().split("\n").map((l) => l.split("\t"));
const msgs = readFileSync(fw + "build/t1.log", "utf8").trim().split("\n"); let bad = 0; const seen = new Map();
for (const l of msgs) { const i = l.indexOf(" "), r = check(l.slice(0, i), l.slice(i + 1)); if (!r.ok) { bad++; console.log(r, l); } else seen.set(r.module.id + r.data.metric, 1); }
const missing = P.modules.flatMap((m) => Object.keys(m.metrics).filter((k) => !seen.has(m.id + k)).map((k) => `${m.id} ${k}`));
const failed = rows.filter((r) => r[2] !== "PASS");
writeFileSync(root + "evidence/edge_tests.md", `# Edge logic tests T1-T4 (${P.modules.length} modules)\n\nRun ${new Date().toISOString()} on the firmware's own module code, compiled for the PC with a virtual clock.\nSensor values are simulated.\n\n| Module | Test | Result | Observation |\n|---|---|---|---|\n${rows.map((r) => `| ${r[0]} ${P.modules.find((m) => m.id === r[0]).title} | ${r[1]} | ${r[2]} | ${r[3]} |`).join("\n")}\n\nSchema check: ${msgs.length} T1 messages validated, ${bad} rejected. Specified metrics never seen: ${missing.join(", ") || "none"}.\n`);
writeFileSync(root + "evidence/edge_tests.json", JSON.stringify(rows));
console.log(`${rows.length - failed.length}/${rows.length} edge tests passed; ${msgs.length} messages checked, ${bad} rejected; missing metrics: ${missing.join(", ") || "none"}`);
for (const r of failed) console.log(r.join("  "));
process.exit(failed.length || bad || missing.length ? 1 : 0);
