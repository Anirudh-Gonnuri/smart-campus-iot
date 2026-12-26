# CHRIST Smart Campus

Six IoT modules on one platform: ESP32 edge logic, MQTT, validation, storage, alerts and a live dashboard.
All sensor values are **simulated**. This is an educational prototype, not a live deployment.

## Run

Needs Node.js 22.13 or later and g++ (on Windows, use WSL). There is nothing to install with npm.

    npm start

Open http://localhost:8080 and sign in with a demo account:

| User | Password | Can do |
|---|---|---|
| viewer | viewer | Read only |
| operator | operator | Acknowledge alerts, send test inputs |
| admin | admin | Also change thresholds and disable devices |

If a port is busy: `PORT=8090 MQTT_PORT=1884 npm start`.
`npm run server` starts the platform without the virtual devices.

## Test

    npm test

Runs the edge tests for every module, then the platform tests (about 4 minutes, because one test cuts the network for 150 s).
Results go to `evidence/`.

## Wokwi

Open a folder such as `firmware/wokwi/1_1_classroom` in VS Code with the Wokwi extension and start the simulator.
`firmware.bin` is already in the folder. The board prints each message as a `[PUB]` line on the serial monitor.
Serial commands: `set <input> <value>`, `fault <input>`, `auto all`, `reset`.

To rebuild, copy `firmware/src/secrets.example.h` to `secrets.h`, then run `pio run` in `firmware/`.

## Folders

| Path | Content |
|---|---|
| `Report_*.pdf` | Project report |
| `catalogue.mjs` | Modules, pins, metrics and thresholds |
| `firmware/src` | Edge logic (`modules.cpp`), ESP32 program (`main.cpp`), virtual devices, tests |
| `firmware/wokwi` | One Wokwi circuit per module |
| `platform` | MQTT broker, validator, server and dashboard |
| `tools` | Generator, tests and report builder |
| `docs` | Pin map, bill of materials, wiring drawings |
| `evidence` | Test results, sample messages and screenshots |

Messages use schema v1.0.
