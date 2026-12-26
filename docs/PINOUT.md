# Pin map

Generated from `catalogue.mjs`. Analog inputs use ADC1 so they work while Wi-Fi is on.

## 1.1 Intelligent Classroom (`CLASS-A-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Light level | in | 34 | LDR + 10k divider |
| CO2 (potentiometer) | in | 35 | MQ-135 (optional) |
| PIR motion | in | 4 | PIR HC-SR501 |
| Temperature | in | 5 | DHT22 |
| Light | out | 13 | LED + 220 Ω |
| Fan | out | 14 | LED + 220 Ω |

## 1.2 Smart Parking (`PARK-P1-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Slot 1 distance | in | 4 / 5 | HC-SR04 |
| Slot 2 distance | in | 13 / 14 | HC-SR04 |
| Slot 3 distance | in | 16 / 17 | HC-SR04 |
| Car at gate | in | 18 | IR sensor / button |
| Slot 1 taken | out | 19 | LED + 220 Ω |
| Slot 2 taken | out | 23 | LED + 220 Ω |
| Slot 3 taken | out | 25 | LED + 220 Ω |
| Slot 1 free | out | 26 | LED + 220 Ω |
| Slot 2 free | out | 27 | LED + 220 Ω |
| Slot 3 free | out | 15 | LED + 220 Ω |
| Entry gate | out | 33 | SG90 servo |

## 1.3 Smart Energy (`ENERGY-B-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Bench voltage (pot) | in | 34 | INA219 on 12 V bench load |
| Bench current (pot) | in | 35 | INA219 |
| Load relay | out | 4 | 5 V relay module |
| Overload | out | 5 | LED + 220 Ω |

## 1.4 Smart Water (`WATER-T1-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Flow (pot) | in | 34 | YF-S201 |
| Tank level | in | 4 / 5 | HC-SR04 |
| Outlet valve open | in | 13 | Valve switch |
| Refill pump | out | 14 | 5 V relay module |
| Low level / leak | out | 16 | LED + 220 Ω |

## 1.5 Smart Waste (`WASTE-W1-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Bin fill | in | 4 / 5 | HC-SR04 |
| Hand wave | in | 13 | IR proximity |
| Lid | out | 14 | SG90 servo |
| Collect | out | 16 | LED + 220 Ω |

## 1.6 Campus Safety (`SAFETY-L1-ESP32-01`)

| Signal | Direction | GPIO | Part |
|---|---|---|---|
| Gas (pot) | in | 34 | MQ-2, safe test input |
| Temperature | in | 4 | DHT22 |
| Event button | in | 5 | Push-button |
| Reset button | in | 13 | Push-button |
| Buzzer | out | 14 | Active buzzer |
| Strobe | out | 16 | LED + 220 Ω |
