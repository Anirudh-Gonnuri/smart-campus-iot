// Single source of truth for every module: identity, pins, metrics, thresholds.
// tools/generate.mjs turns it into the firmware tables, Wokwi diagrams and docs; the platform reads it directly.
//
// inputs : [name, kind, sim, label, hardware, map?]
//   kind : din | adc | ldr | ntc | dht_t | dht_h | sonar | mpu
//   sim  : [low, high, period_s] slow sine used by the virtual fleet; for din: [duty 0..1, 0, period_s]
//   map  : [raw0, value0, raw1, value1] linear calibration (raw = ADC count or cm)
// outputs: [name, kind(led|servo|buzzer|relay), label]
// metrics: name -> [unit, min, max]     params: name -> default threshold (editable by an administrator)
const B = ["bool", 0, 1];
const T = ["text"];
const adc = (lo, hi) => [0, lo, 4095, hi];

export const DOMAINS = {
  campus: "Smart Campus", factory: "Smart Factory", traffic: "Vehicles & Traffic",
  agro: "Smart Agro-Farm", grid: "Smart Grid", health: "Health & Environment",
};

const m = (id, domain, module, title, zone, device, inputs, outputs, metrics, params, extra = {}) =>
  ({ id, domain, module, title, zone, device, inputs, outputs, metrics, params, ...extra });

export const MODULES = [
  m("1.1", "campus", "intelligent_classroom", "Intelligent Classroom", "ROOM_204", "CAMPUS-A-ESP32-01",
    [["motion", "din", [0.8, 0, 90], "PIR motion", "PIR HC-SR501"], ["lux", "ldr", [80, 700, 400], "Light level", "LDR + 10k divider"],
     ["temp", "dht_t", [25, 32, 500], "Temperature", "DHT22"], ["co2", "adc", [500, 950, 600], "CO2 (potentiometer)", "MQ-135 (optional)", adc(400, 2000)]],
    [["light", "led", "Light"], ["fan", "led", "Fan"]],
    { occupancy_detected: B, light_level: ["lux", 0, 100000], temperature: ["celsius", -40, 80], co2_ppm: ["ppm", 0, 5000], light_on: B, fan_on: B },
    { dark_lux: 300, fan_on_c: 30, fan_off_c: 27, vacancy_s: 30, co2_limit: 1200, eco_dim: 0, fan_inhibit: 0 },
    { v1: ["classroom", "BLOCK-A", "ROOM-204", "CLASS-A-ESP32-01"] }),
  m("1.2", "campus", "smart_parking", "Smart Parking", "PARKING_P1", "CAMPUS-P1-ESP32-02",
    [["slot1", "sonar", [6, 40, 300], "Slot 1 distance", "HC-SR04"], ["slot2", "sonar", [5, 45, 470], "Slot 2 distance", "HC-SR04"],
     ["slot3", "sonar", [15, 60, 390], "Slot 3 distance", "HC-SR04"], ["car", "din", [0.15, 0, 60], "Car at gate", "IR sensor / button"]],
    [["red1", "led", "Slot 1 taken"], ["red2", "led", "Slot 2 taken"], ["red3", "led", "Slot 3 taken"],
     ["green1", "led", "Slot 1 free"], ["green2", "led", "Slot 2 free"], ["green3", "led", "Slot 3 free"], ["gate", "servo", "Entry gate"]],
    { slot_occupied: B, total_slots: ["count", 0, 100], occupied_slots: ["count", 0, 100], available_slots: ["count", 0, 100], gate_state: T },
    { occupied_cm: 10, free_cm: 13, gate_force: 0 }, { v1: ["parking", "PARKING-P1", "ZONE-P1", "PARK-P1-ESP32-01"] }),
  m("1.3", "campus", "smart_energy", "Smart Energy", "BLOCK_B", "CAMPUS-B-ESP32-03",
    [["volts", "adc", [11.7, 12.4, 200], "Bench voltage (pot)", "INA219 on 12 V bench load", adc(0, 15)], ["amps", "adc", [0.3, 1.6, 260], "Bench current (pot)", "INA219", adc(0, 3)]],
    [["load", "relay", "Load relay"], ["warn", "led", "Overload"]],
    { power_w: ["W", 0, 1000], energy_kwh: ["kWh", 0, 100000], voltage_v: ["V", 0, 60], current_a: ["A", 0, 20], load_on: B },
    { max_amps: 2, reclose_amps: 1.5 }, { v1: ["energy", "BLOCK-B", "PANEL-DEMO", "ENERGY-B-ESP32-01"] }),
  m("1.4", "campus", "smart_water", "Smart Water", "TANK_T1", "CAMPUS-T1-ESP32-04",
    [["level", "sonar", [18, 92, 600], "Tank level", "HC-SR04", [20, 0, 4, 100]], ["flow", "adc", [1, 8, 140], "Flow (pot)", "YF-S201", adc(0, 30)],
     ["outlet", "din", [1, 0, 0], "Outlet valve open", "Valve switch"]],
    [["pump", "relay", "Refill pump"], ["warn", "led", "Low level / leak"]],
    { tank_level_pct: ["percent", 0, 100], water_flow_lpm: ["lpm", 0, 100], pump_state: B, leak_detected: B },
    { low_pct: 20, full_pct: 85, leak_lpm: 0.5 }, { v1: ["water", "UTILITY", "TANK-T1", "WATER-T1-ESP32-01"] }),
  m("1.5", "campus", "smart_waste", "Smart Waste", "BIN_W1", "CAMPUS-W1-ESP32-05",
    [["fill", "sonar", [25, 86, 700], "Bin fill", "HC-SR04", [30, 0, 3, 100]], ["hand", "din", [0.1, 0, 80], "Hand wave", "IR proximity"]],
    [["lid", "servo", "Lid"], ["full", "led", "Collect"]],
    { bin_fill_pct: ["percent", 0, 100], collection_required: B, lid_open: B },
    { collect_pct: 80, clear_pct: 75 }, { v1: ["waste", "CANTEEN", "BIN-W1", "WASTE-W1-ESP32-01"] }),
  m("1.6", "campus", "campus_safety", "Campus Safety", "LAB_L1", "CAMPUS-L1-ESP32-06",
    [["gas", "adc", [60, 180, 300], "Gas (pot)", "MQ-2, safe test input", adc(0, 1000)], ["temp", "dht_t", [26, 31, 500], "Temperature", "DHT22"],
     ["panic", "din", [0, 0, 0], "Event button", "Push-button"], ["reset", "din", [0, 0, 0], "Reset button", "Push-button"]],
    [["buzzer", "buzzer", "Buzzer"], ["strobe", "led", "Strobe"]],
    { smoke_detected: B, gas_ppm: ["ppm", 0, 10000], temperature: ["celsius", -40, 125], alarm_active: B },
    { gas_limit: 400, temp_limit: 55 }, { v1: ["safety", "BLOCK-L", "LAB-L1", "SAFETY-L1-ESP32-01"] }),

  m("2.1", "factory", "machine_health", "Predictive Machine Health", "LINE_1", "FACTORY-L1-ESP32-01",
    [["vib", "mpu", [0.2, 1.1, 210], "Vibration RMS", "MPU6050"], ["temp", "ntc", [45, 68, 480], "Motor temperature", "DS18B20 (NTC in simulation)"]],
    [["motor", "relay", "Motor relay"], ["warn", "led", "Maintenance"]],
    { vibration_rms_g: ["g", 0, 16], motor_temp_c: ["celsius", -40, 150], machine_running: B },
    { vib_limit: 1.5, trip_c: 80, restart_c: 60 }),
  m("2.2", "factory", "quality_sorting", "Conveyor & Quality Sorting", "LINE_2", "FACTORY-L2-ESP32-02",
    [["item", "din", [0.4, 0, 7], "Item at sensor", "IR object sensor"], ["height", "adc", [4.1, 6.2, 53], "Item height (pot)", "Ultrasonic height sensor", adc(0, 10)]],
    [["belt", "relay", "Conveyor"], ["arm", "servo", "Diverter arm"], ["reject", "led", "Reject"]],
    { items_processed: ["count", 0, 1e9], defect_count: ["count", 0, 1e9], conveyor_active: B, line_efficiency_pct: ["percent", 0, 100] },
    { min_cm: 4, max_cm: 6 }),
  m("2.3", "factory", "shopfloor_safety", "Shop-Floor Safety & Exhaust", "LINE_3", "FACTORY-L3-ESP32-03",
    [["voc", "adc", [120, 430, 420], "VOC (pot)", "MQ-135", adc(0, 1000)], ["curtain", "din", [0, 0, 0], "Curtain broken", "IR light curtain"], ["estop", "din", [0, 0, 0], "E-stop", "Push-button"]],
    [["exhaust", "relay", "Exhaust fan"], ["machine", "relay", "Machine"], ["buzzer", "buzzer", "Buzzer"]],
    { voc_ppm: ["ppm", 0, 10000], exhaust_fan_on: B, safety_curtain_breached: B, emergency_stop: B, machine_running: B },
    { voc_on: 400, voc_off: 300, restart_s: 3 }),

  m("3.1", "traffic", "adaptive_signal", "Adaptive Traffic Signal", "JUNCTION_1", "TRAFFIC-J1-ESP32-01",
    ["north", "east", "south", "west"].map((l, i) => ["q_" + l, "adc", [[1, 12, 130], [0, 9, 170], [2, 14, 210], [0, 7, 90]][i], `Queue ${l} (pot)`, "IR / ultrasonic pair", adc(0, 20)]),
    ["n", "e", "s", "w"].flatMap((l) => [["r", "Red"], ["y", "Yellow"], ["g", "Green"]].map(([c, t]) => [`${l}_${c}`, "led", `${l.toUpperCase()} ${t}`])),
    { lane_vehicle_count: ["count", 0, 200], active_green_lane: T, signal_cycle_sec: ["s", 0, 600], congestion_index: ["percent", 0, 100] },
    { base_green_s: 5, per_vehicle_s: 1.5, max_green_s: 30, congestion_pct: 70, closed_lane: 0 }),
  m("3.2", "traffic", "v2i_advisory", "V2I Speed & Collision Advisory", "ROAD_R1", "TRAFFIC-R1-ESP32-02",
    [["obstacle", "sonar", [30, 180, 80], "Obstacle distance", "HC-SR04"], ["school", "din", [0.35, 0, 120], "Slow-zone beacon", "V2I roadside unit"], ["impact", "mpu", [0.1, 0.5, 70], "Impact g", "MPU6050"]],
    [["motor", "relay", "Drive motor"], ["brake", "led", "AEB"], ["sos", "led", "Crash"]],
    { vehicle_speed_cms: ["cm/s", 0, 300], obstacle_distance_cm: ["cm", 0, 450], aeb_triggered: B, crash_detected: B },
    { cruise_cms: 60, zone_cms: 25, brake_cm: 15, release_cm: 20, crash_g: 2.5 }),
  m("3.3", "traffic", "emergency_corridor", "Emergency Green Corridor", "JUNCTION_2", "TRAFFIC-J2-ESP32-03",
    [["tag", "din", [0.08, 0, 240], "Ambulance tag", "MFRC522 / IR beacon"], ["approach", "sonar", [60, 180, 60], "Approach distance", "HC-SR04"]],
    [["em_green", "led", "Emergency lane green"], ["cross_red", "led", "Cross traffic red"], ["buzzer", "buzzer", "Buzzer"]],
    { emergency_vehicle_detected: B, corridor_preempted: B, clearance_time_sec: ["s", 0, 3600] }, { range_cm: 200, hold_s: 2 }),

  m("4.1", "agro", "drip_irrigation", "Precision Drip Irrigation", "FIELD_1", "AGRO-F1-ESP32-01",
    [["soil1", "adc", [30, 68, 520], "Soil zone 1 (pot)", "Capacitive soil sensor", adc(0, 100)], ["soil2", "adc", [32, 72, 640], "Soil zone 2 (pot)", "Capacitive soil sensor", adc(0, 100)],
     ["temp", "ntc", [22, 29, 700], "Soil temperature", "DS18B20 (NTC in simulation)"], ["rain", "din", [0.1, 0, 500], "Rain", "Rain-drop sensor"]],
    [["valve1", "relay", "Valve 1"], ["valve2", "relay", "Valve 2"]],
    { soil_moisture_pct: ["percent", 0, 100], soil_temp_c: ["celsius", -40, 80], rain_detected: B, irrigation_valve_open: B }, { dry_pct: 35, wet_pct: 65, alert_pct: 25 }),
  m("4.2", "agro", "greenhouse_climate", "Greenhouse Micro-Climate", "GREENHOUSE_1", "AGRO-G1-ESP32-02",
    [["temp", "dht_t", [25, 33, 450], "Air temperature", "DHT22"], ["hum", "dht_h", [50, 75, 380], "Humidity", "DHT22"], ["lux", "ldr", [120, 900, 420], "Light", "BH1750 / LDR"]],
    [["vent", "servo", "Roof vent"], ["fan", "relay", "Exhaust fan"], ["grow", "led", "Grow light"]],
    { air_temp_c: ["celsius", -40, 80], air_humidity_pct: ["percent", 0, 100], solar_lux: ["lux", 0, 100000], grow_light_on: B, vent_angle_deg: ["deg", 0, 180] },
    { hot_c: 32, cool_c: 29, lux_on: 200, lux_off: 300, photoperiod: 1 }),
  m("4.3", "agro", "fertigation_guard", "Fertigation & Perimeter Guard", "FIELD_2", "AGRO-F2-ESP32-03",
    [["tds", "adc", [760, 1080, 300], "Nutrient TDS (pot)", "TDS/EC sensor", adc(0, 2000)], ["motion", "din", [0.06, 0, 300], "Perimeter motion", "PIR"], ["lux", "ldr", [10, 400, 600], "Ambient light", "LDR"]],
    [["pump", "relay", "Dosing pump"], ["deter", "buzzer", "Deterrent"]],
    { nutrient_tds_ppm: ["ppm", 0, 5000], dosing_pump_active: B, perimeter_intrusion: B, deterrent_active: B }, { tds_low: 800, tds_ok: 1000, night_lux: 50, deter_s: 10 }),

  m("5.1", "grid", "solar_storage", "Solar & Battery Optimizer", "SOLAR_1", "GRID-S1-ESP32-01",
    [["volts", "adc", [10, 18, 400], "Panel voltage (pot)", "INA219 (solar)", adc(0, 20)], ["amps", "adc", [0.2, 1.4, 400], "Panel current (pot)", "INA219 (solar)", adc(0, 2)], ["soc", "adc", [24, 90, 800], "Battery SOC (pot)", "INA219 (battery)", adc(0, 100)]],
    [["battery", "relay", "Battery feed"], ["mains", "relay", "Grid backup"]],
    { solar_power_w: ["W", 0, 10000], battery_soc_pct: ["percent", 0, 100], power_source_mode: T }, { cutoff_pct: 20, reconnect_pct: 30 }),
  m("5.2", "grid", "load_shedding", "Demand Response & Load Shedding", "FEEDER_1", "GRID-F1-ESP32-02",
    [["load", "adc", [60, 128, 360], "Demand (pot)", "INA219 / ACS712", adc(0, 200)], ["soc", "adc", [45, 90, 700], "Battery reserve (pot)", "INA219", adc(0, 100)]],
    [["critical", "relay", "Hospital / lights"], ["hvac", "relay", "HVAC"], ["ev", "relay", "EV charger"]],
    { total_load_w: ["W", 0, 10000], shed_stage: ["stage", 0, 2], critical_load_active: B, non_critical_load_active: B }, { stage1_w: 120, stage2_w: 140, band_w: 15, reserve_pct: 30 }),
  m("5.3", "grid", "transformer_fault", "Transformer & Line Fault Isolator", "SUBSTATION_1", "GRID-T1-ESP32-03",
    [["temp", "ntc", [50, 72, 500], "Core temperature", "DS18B20 (NTC in simulation)"], ["amps", "adc", [2, 6, 200], "Line current (pot)", "ACS712", adc(0, 10)],
     ["open1", "din", [0, 0, 0], "Line 1 open", "Continuity loop"], ["open2", "din", [0, 0, 0], "Line 2 open", "Continuity loop"], ["reset", "din", [0, 0, 0], "Breaker reset", "Push-button"]],
    [["breaker", "relay", "Breaker closed"], ["fault", "led", "Fault"]],
    { transformer_temp_c: ["celsius", -40, 200], line_continuity_ok: B, breaker_tripped: B, fault_zone: T }, { trip_c: 95, short_a: 8 }),

  m("6.1", "health", "cold_chain", "Cold-Chain Logistics", "CARRIER_1", "HEALTH-C1-ESP32-01",
    [["temp", "dht_t", [3.2, 6.6, 300], "Box temperature", "SHT31 / DS18B20 (DHT22 in simulation)"], ["hum", "dht_h", [40, 55, 400], "Box humidity", "SHT31"], ["lid", "din", [0.1, 0, 100], "Lid open", "Reed switch"], ["reset", "din", [0, 0, 0], "New batch", "Push-button"]],
    [["cooler", "relay", "Peltier cooler"], ["buzzer", "buzzer", "Buzzer"]],
    { box_temp_c: ["celsius", -40, 80], box_humidity_pct: ["percent", 0, 100], lid_open: B, cold_chain_valid: B }, { min_c: 2, max_c: 8, cool_on_c: 6, cool_off_c: 4, lid_s: 15 }),
  m("6.2", "health", "air_noise", "Air Quality & Noise Node", "STREET_1", "HEALTH-S1-ESP32-02",
    [["pm25", "adc", [20, 58, 420], "PM2.5 (pot)", "PMS5003", adc(0, 500)], ["noise", "adc", [48, 72, 90], "Noise (pot)", "Analog sound sensor", adc(30, 120)]],
    [["green", "led", "Good"], ["red", "led", "Polluted"]],
    { pm25_ugm3: ["ug/m3", 0, 1000], aqi_index: ["aqi", 0, 500], noise_db: ["dBA", 0, 140], pollution_alert: B }, { pm_limit: 60, noise_limit: 75, sustain_s: 60 }),
  m("6.3", "health", "flood_warning", "Stormwater & Flood Warning", "DRAIN_1", "HEALTH-D1-ESP32-03",
    [["level", "sonar", [20, 66, 540], "Drain level", "HC-SR04", [40, 0, 4, 100]], ["rain", "din", [0.3, 0, 540], "Rain contact", "Water-contact sensor"]],
    [["pump", "relay", "Drain pump"], ["barrier", "servo", "Flood barrier"], ["beacon", "led", "Beacon"]],
    { drain_level_pct: ["percent", 0, 100], drain_pump_on: B, flood_alert_level: ["level", 0, 2], rain_detected: B }, { pump_pct: 60, pump_off_pct: 50, flood_pct: 85, flood_clear_pct: 75 }),
];

/** PROFILE=campus: the six modules on the v1.0 schema. PROFILE=city: all 21 on v2.0. */
export function profile(name) {
  const campus = name === "campus";
  const list = MODULES.filter((x) => !campus || x.v1).map((x) => {
    const r = campus
      ? { ...x, module: x.v1[0], building: x.v1[1], zone: x.v1[2], device: x.v1[3] }
      : { ...x, building: null };
    r.base = campus
      ? `christ-smart-campus/v1/${r.module}/${r.building.toLowerCase()}/${r.device}`
      : `christ-smart-city/v2/${r.domain}/${r.module}/${r.zone}/${r.device}`;
    if (campus) r.metrics = Object.fromEntries(Object.entries(x.metrics).map(([k, v]) => [k, v[0] === "celsius" ? ["C", ...v.slice(1)] : v]));
    return r;
  });
  return { name: campus ? "campus" : "city", title: campus ? "CHRIST Smart Campus" : "CHRIST Smart City", campus, modules: list };
}
