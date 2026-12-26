# Platform tests

Run 2026-12-26T15:56:40.651Z over real MQTT and HTTP on one PC. Devices are the virtual fleet (simulated sensors).

| ID | Test | Result | Observation |
|---|---|---|---|
| P1 | Valid feed from every module is shown | PASS | 6 modules online with all metrics after 0.1 s |
| P2 | Missing required field | PASS | flagged as MISSING_FIELD |
| P2 | Malformed JSON | PASS | flagged as MALFORMED_JSON |
| P2 | Invalid timestamp | PASS | flagged as BAD_TIMESTAMP |
| P2 | Out-of-range value | PASS | flagged as OUT_OF_RANGE |
| P2 | Wrong value type | PASS | flagged as BAD_TYPE |
| P2 | Unknown module | PASS | flagged as UNKNOWN_MODULE |
| P2 | Unknown device | PASS | flagged as UNKNOWN_DEVICE |
| P2 | Device tries to send a command | PASS | flagged as NOT_AUTHORISED |
| P3 | Broker login with a wrong password | PASS | connection refused |
| P4 | Alert has the right source, time and severity | PASS | SAFETY-L1-ESP32-01, critical, on the platform 57 ms after the command |
| P5 | Rule: safety alarm opens the parking gate | PASS | gate open after 105 ms |
| P6 | Roles | PASS | viewer acknowledge 403, operator acknowledge 200, operator threshold change 403 |
| P7 | Remote reset clears the alarm | PASS | cleared after 103 ms; the alert stays in the history |
| P8 | Administrator threshold reaches the device | PASS | bin flagged at the new 10% limit after 104 ms |
| P10 | CSV export | PASS | 41 readings exported |
| T5 | Network disconnect for 150 s, all 6 modules | PASS | every node flagged offline 120 s after the cut; all online 0.1 s after reconnecting |
