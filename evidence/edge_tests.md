# Edge logic tests T1-T4 (6 modules)

Run 2026-12-26T16:05:06.927Z on the firmware's own module code, compiled for the PC with a virtual clock.
Sensor values are simulated.

| Module | Test | Result | Observation |
|---|---|---|---|
| 1.1 Intelligent Classroom | T1 | PASS | 5 min simulated: 196 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.1 Intelligent Classroom | T2 | PASS | fan -> 1 after 50 ms; QoS 1 alert 'poor_air' after 50 ms |
| 1.1 Intelligent Classroom | T3 | PASS | temp swung 29.7/30.3 60 times: fan switched 1 time(s), 0 repeated alert(s) |
| 1.1 Intelligent Classroom | T4 | PASS | temp disconnected: fan held at 0, warning raised; recovered after reconnecting |
| 1.2 Smart Parking | T1 | PASS | 5 min simulated: 227 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.2 Smart Parking | T2 | PASS | red1 -> 1 after 50 ms; QoS 1 alert 'parking_full' after 50 ms |
| 1.2 Smart Parking | T3 | PASS | slot1 swung 9.7/10.3 60 times: red1 switched 1 time(s), 0 repeated alert(s) |
| 1.2 Smart Parking | T4 | PASS | slot1 disconnected: green1 held at 0, warning raised; recovered after reconnecting |
| 1.3 Smart Energy | T1 | PASS | 5 min simulated: 165 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.3 Smart Energy | T2 | PASS | load -> 0 after 50 ms; QoS 1 alert 'overload' after 50 ms |
| 1.3 Smart Energy | T3 | PASS | amps swung 1.95/2.05 60 times: load switched 1 time(s), 0 repeated alert(s) |
| 1.3 Smart Energy | T4 | PASS | amps disconnected: load held at 0, warning raised; recovered after reconnecting |
| 1.4 Smart Water | T1 | PASS | 5 min simulated: 134 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.4 Smart Water | T2 | PASS | pump -> 1 after 50 ms; QoS 1 alert 'low_level' after 50 ms |
| 1.4 Smart Water | T3 | PASS | level swung 19.5/20.5 60 times: pump switched 1 time(s), 0 repeated alert(s) |
| 1.4 Smart Water | T4 | PASS | level disconnected: pump held at 0, warning raised; recovered after reconnecting |
| 1.5 Smart Waste | T1 | PASS | 5 min simulated: 103 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.5 Smart Waste | T2 | PASS | full -> 1 after 50 ms; QoS 1 alert 'collection_required' after 50 ms |
| 1.5 Smart Waste | T3 | PASS | fill swung 79.5/80.5 60 times: full switched 1 time(s), 0 repeated alert(s) |
| 1.5 Smart Waste | T4 | PASS | fill disconnected: lid held at 0, warning raised; recovered after reconnecting |
| 1.6 Campus Safety | T1 | PASS | 5 min simulated: 134 messages, longest telemetry gap 10.0 s, 0 alerts |
| 1.6 Campus Safety | T2 | PASS | buzzer -> 1 after 50 ms; QoS 1 alert 'safety_alarm' after 50 ms |
| 1.6 Campus Safety | T3 | PASS | gas swung 395/405 60 times: buzzer switched 1 time(s), 0 repeated alert(s) |
| 1.6 Campus Safety | T4 | PASS | gas disconnected: buzzer held at 0, warning raised; recovered after reconnecting |

Schema check: 959 T1 messages validated, 0 rejected. Specified metrics never seen: none.
