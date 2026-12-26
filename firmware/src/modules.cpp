// Edge logic of all 21 modules. Each step() reads sensors, applies the local rule, drives outputs and
// reports metrics. Rules run on the device, so they keep working without the network.
#include "node.h"

namespace {
// Two-threshold switches: they change past `on`, release past `off`, and keep their state in between.
// If an administrator sets the pair the wrong way round, `on` is used for both, so a rule can never invert.
bool above(bool state, float v, float on, float off) { return v > on ? true : v < fminf(on, off) ? false : state; }
bool below(bool state, float v, float on, float off) { return v < on ? true : v > fmaxf(on, off) ? false : state; }
const char* W(bool warn) { return warn ? "warning" : "normal"; }
const char* C(bool crit) { return crit ? "critical" : "normal"; }

// ───────────── Domain 1: campus ─────────────
struct Classroom : Module {  // 1.1
  uint32_t lastMotion = 0; bool occ = false, fan = false, dark = false;
  void step(Node& n) override {
    if (n.on("motion")) { lastMotion = n.now; occ = true; }
    if (n.now - lastMotion >= n.par("vacancy_s", 30) * 1000) occ = false;
    float t = n.in("temp"), lux = n.in("lux"), co2 = n.in("co2");
    n.bad(t, lux, co2);
    if (!isnan(lux)) dark = lux < n.par("dark_lux", 300);
    if (isnan(t) || !occ || n.par("fan_inhibit", 0) > 0) fan = false;
    else fan = above(fan, t, n.par("fan_on_c", 30), n.par("fan_off_c", 27));
    bool light = occ && (dark || isnan(lux));  // a failed LDR must not leave people in the dark
    n.out("light", light ? (n.par("eco_dim", 0) > 0 ? 0.3f : 1) : 0);
    n.out("fan", fan);
    n.alarm("poor_air", co2 > n.par("co2_limit", 1200), "warning", "CO2 above limit: ventilate the room");
    n.flag("occupancy_detected", occ);
    n.num("light_level", lux, "lux", isnan(lux) ? "fault" : "normal");
    n.num("temperature", t, "celsius", isnan(t) ? "fault" : W(t > n.par("fan_on_c", 30)));
    n.num("co2_ppm", co2, "ppm", isnan(co2) ? "fault" : W(co2 > n.par("co2_limit", 1200)));
    n.flag("light_on", light); n.flag("fan_on", fan);
  }
};
struct Parking : Module {  // 1.2
  bool occ[3] = {}; uint32_t openUntil = 0;
  void step(Node& n) override {
    const char *in[] = {"slot1", "slot2", "slot3"}, *red[] = {"red1", "red2", "red3"}, *green[] = {"green1", "green2", "green3"};
    float d[3]; int used = 0;
    for (int i = 0; i < 3; i++) d[i] = n.in(in[i]);
    n.bad(d[0], d[1], d[2]);
    for (int i = 0; i < 3; i++) {
      occ[i] = isnan(d[i]) ? true : below(occ[i], d[i], n.par("occupied_cm", 10), n.par("free_cm", 13));  // unknown slot = not offered
      used += occ[i];
      n.out(red[i], occ[i]); n.out(green[i], !occ[i]);
      n.flag("slot_occupied", occ[i], isnan(d[i]) ? "fault" : "normal", i + 1);
    }
    if (n.on("car") && used < 3) openUntil = n.now + 5000;
    bool open = (int32_t)(openUntil - n.now) > 0 || n.par("gate_force", 0) > 0;
    n.out("gate", open ? 90 : 0);
    n.alarm("parking_full", used == 3, "warning", "No free slots: entry gate stays closed");
    n.num("total_slots", 3, "count"); n.num("occupied_slots", used, "count");
    n.num("available_slots", 3 - used, "count", W(used == 3));
    n.text("gate_state", open ? "open" : "closed");
  }
};
struct Energy : Module {  // 1.3
  bool tripped = false; double kwh = 0; uint32_t last = 0;
  void step(Node& n) override {
    float v = n.in("volts"), a = n.in("amps"); bool f = n.bad(v, a);
    if (!isnan(a)) tripped = above(tripped, a, n.par("max_amps", 2), n.par("reclose_amps", 1.5));
    bool load = !tripped && !f;
    if (last && !f) kwh += v * a * (n.now - last) / 3.6e9;
    last = n.now;
    n.out("load", load); n.out("warn", tripped || f);
    n.alarm("overload", tripped, "critical", "Bench current above the safe limit: load relay opened");
    const char* s = f ? "fault" : C(tripped);
    n.num("voltage_v", v, "V", isnan(v) ? "fault" : "normal"); n.num("current_a", a, "A", s);
    n.num("power_w", v * a, "W", s); n.num("energy_kwh", kwh, "kWh"); n.flag("load_on", load);
  }
};
struct Water : Module {  // 1.4
  bool pump = false, low = false; uint32_t leakSince = 0;
  void step(Node& n) override {
    float lv = n.in("level"), fl = n.in("flow"); n.bad(lv, fl);
    float lo = n.par("low_pct", 20);
    if (isnan(lv)) pump = false;  // never pump blind: risk of overflow
    else { pump = below(pump, lv, lo, n.par("full_pct", 85)); low = below(low, lv, lo, lo + 5); }
    bool flowing = !isnan(fl) && fl > n.par("leak_lpm", 0.5) && !n.on("outlet");
    if (!flowing) leakSince = n.now;
    bool leak = n.now - leakSince >= 2000;
    n.out("pump", pump); n.out("warn", low || leak);
    n.alarm("low_level", low, "warning", "Tank below the low-level threshold: refill pump started");
    n.alarm("leak", leak, "critical", "Flow detected while the outlet valve is closed");
    n.num("tank_level_pct", lv, "percent", isnan(lv) ? "fault" : W(low)); n.num("water_flow_lpm", fl, "lpm", isnan(fl) ? "fault" : "normal");
    n.flag("pump_state", pump); n.flag("leak_detected", leak, C(leak));
  }
};
struct Waste : Module {  // 1.5
  bool full = false; uint32_t lidUntil = 0;
  void step(Node& n) override {
    float f = n.in("fill"); n.bad(f);
    if (!isnan(f)) full = above(full, f, n.par("collect_pct", 80), n.par("clear_pct", 75));
    if (n.on("hand")) lidUntil = n.now + 5000;
    bool lid = (int32_t)(lidUntil - n.now) > 0;
    n.out("lid", lid ? 90 : 0); n.out("full", full);
    n.alarm("collection_required", full, "warning", "Bin above the collection threshold");
    n.num("bin_fill_pct", f, "percent", isnan(f) ? "fault" : W(full)); n.flag("collection_required", full, W(full)); n.flag("lid_open", lid);
  }
};
struct Safety : Module {  // 1.6
  bool latched = false;
  void step(Node& n) override {
    float g = n.in("gas"), t = n.in("temp"); n.bad(g, t);
    bool smoke = g > n.par("gas_limit", 400) || n.on("panic"), hot = t > n.par("temp_limit", 55);
    bool reset = n.resetPressed();
    if (smoke || hot) latched = true; else if (reset) latched = false;
    n.out("buzzer", latched); n.out("strobe", latched && (n.now / 250) % 2);
    n.alarm("safety_alarm", latched, "critical", "Demo gas, heat or button event: local alarm sounding");
    n.flag("smoke_detected", smoke, C(smoke)); n.num("gas_ppm", g, "ppm", isnan(g) ? "fault" : C(g > n.par("gas_limit", 400)));
    n.num("temperature", t, "celsius", isnan(t) ? "fault" : C(hot)); n.flag("alarm_active", latched, C(latched));
  }
};

// ───────────── Domain 2: factory ─────────────
struct Machine : Module {  // 2.1
  bool cut = false, vib = false;
  void step(Node& n) override {
    float g = n.in("vib"), t = n.in("temp"); bool f = n.bad(g, t);
    if (!isnan(t)) cut = above(cut, t, n.par("trip_c", 80), n.par("restart_c", 60));
    float lim = n.par("vib_limit", 1.5);
    if (!isnan(g)) vib = above(vib, g, lim, lim * 0.8f);
    bool run = !cut && !f;
    n.out("motor", run); n.out("warn", vib || cut || f);
    n.alarm("maintenance_due", vib, "warning", "Abnormal vibration: schedule preventive maintenance");
    n.alarm("motor_overheat", cut, "critical", "Motor over temperature: relay cut by interlock");
    n.num("vibration_rms_g", g, "g", isnan(g) ? "fault" : W(vib)); n.num("motor_temp_c", t, "celsius", isnan(t) ? "fault" : C(cut)); n.flag("machine_running", run);
  }
};
struct Sorter : Module {  // 2.2
  bool prev = false; uint32_t armUntil = 0; long total = 0, defects = 0;
  void step(Node& n) override {
    float h = n.in("height"); bool f = n.bad(h), item = n.on("item");
    if (item && !prev && !f) {
      total++;
      if (h < n.par("min_cm", 4) || h > n.par("max_cm", 6)) { defects++; armUntil = n.now + 1500; }
    }
    prev = item;
    bool arm = (int32_t)(armUntil - n.now) > 0;
    n.out("belt", !f); n.out("arm", arm ? 45 : 0); n.out("reject", arm);
    n.alarm("defect_rejected", arm, "warning", "Item out of tolerance: diverted to the reject chute");
    n.num("items_processed", total, "count"); n.num("defect_count", defects, "count"); n.flag("conveyor_active", !f, f ? "fault" : "normal");
    n.num("line_efficiency_pct", total ? 100.0f * (total - defects) / total : 100, "percent");
  }
};
struct ShopFloor : Module {  // 2.3
  bool fan = false, ran = false; uint32_t stopAt = 0;
  void step(Node& n) override {
    float v = n.in("voc"); bool f = n.bad(v), br = n.on("curtain"), es = n.on("estop");
    fan = f ? true : above(fan, v, n.par("voc_on", 400), n.par("voc_off", 300));  // ventilate when unsure
    if (br || es) { stopAt = n.now; ran = true; }
    bool run = !(br || es) && (!ran || n.now - stopAt >= n.par("restart_s", 3) * 1000);
    n.out("exhaust", fan); n.out("machine", run); n.out("buzzer", br || es);
    n.alarm("fumes", fan && !f, "warning", "VOC level high: exhaust fan running");
    n.alarm("curtain_breach", br, "critical", "Safety curtain broken: machine halted");
    n.alarm("emergency_stop", es, "critical", "Emergency stop pressed");
    n.num("voc_ppm", v, "ppm", f ? "fault" : W(fan)); n.flag("exhaust_fan_on", fan); n.flag("safety_curtain_breached", br, C(br)); n.flag("emergency_stop", es, C(es)); n.flag("machine_running", run);
  }
};

// ───────────── Domain 3: traffic ─────────────
struct Signal : Module {  // 3.1
  int lane = 0; bool yellow = false, started = false, jam = false; uint32_t since = 0; float green = 5, cycle = 0, sum = 0;
  float q[4];
  float greenFor(Node& n, int i) { return fminf(n.par("base_green_s", 5) + q[i] * n.par("per_vehicle_s", 1.5), n.par("max_green_s", 30)); }
  void step(Node& n) override {
    const char *in[] = {"q_north", "q_east", "q_south", "q_west"}, *names[] = {"north", "east", "south", "west"};
    const char *R[] = {"n_r", "e_r", "s_r", "w_r"}, *Y[] = {"n_y", "e_y", "s_y", "w_y"}, *G[] = {"n_g", "e_g", "s_g", "w_g"};
    float raw[4], tot = 0;
    for (int i = 0; i < 4; i++) raw[i] = n.in(in[i]);
    n.bad(raw[0], raw[1], raw[2], raw[3]);
    int closed = (int)n.par("closed_lane", 0) - 1;
    for (int i = 0; i < 4; i++) {
      q[i] = isnan(raw[i]) ? 5 : floorf(raw[i] + 0.5f);  // failed detector: fall back to a fixed demand
      tot += q[i];
      n.num("lane_vehicle_count", q[i], "count", isnan(raw[i]) ? "fault" : "normal", i + 1);
    }
    if (!started) { started = true; since = n.now; green = greenFor(n, 0); }
    uint32_t el = n.now - since;
    if (!yellow && el >= green * 1000) { yellow = true; since = n.now; }
    else if (yellow && el >= 2000) {  // pick the next lane that has traffic and is open
      int next = lane;
      for (int k = 1; k <= 4; k++) { int c = (lane + k) % 4; if (c != closed && q[c] >= 1) { next = c; break; } }
      if (next == closed) next = (closed + 1) % 4;
      sum += green + 2;
      if (next <= lane) { cycle = sum; sum = 0; }
      lane = next; yellow = false; since = n.now; green = greenFor(n, lane);
    }
    for (int i = 0; i < 4; i++) { n.out(R[i], i != lane); n.out(Y[i], i == lane && yellow); n.out(G[i], i == lane && !yellow); }
    float idx = fminf(tot / 80 * 100, 100), lim = n.par("congestion_pct", 70);
    jam = above(jam, idx, lim, lim - 10);
    n.alarm("congestion", jam, "warning", "Junction congestion index above the limit");
    n.alarm("lane_closed", closed >= 0, "warning", "Lane closed by the city platform: traffic rerouted");
    n.text("active_green_lane", names[lane]); n.num("signal_cycle_sec", cycle, "s"); n.num("congestion_index", idx, "percent", W(jam));
  }
};
struct Vehicle : Module {  // 3.2
  bool aeb = false, crash = false; float speed = 0;
  void step(Node& n) override {
    float d = n.in("obstacle"), g = n.in("impact"); bool f = n.bad(d, g), reset = n.resetPressed();
    aeb = isnan(d) ? true : below(aeb, d, n.par("brake_cm", 15), n.par("release_cm", 20));  // blind = stop
    if (g > n.par("crash_g", 2.5)) crash = true; else if (reset) crash = false;
    float target = aeb || crash ? 0 : n.on("school") ? n.par("zone_cms", 25) : n.par("cruise_cms", 60);
    speed = target < speed ? (target == 0 ? 0 : fmaxf(target, speed - 2)) : fminf(target, speed + 1);
    n.out("motor", speed / 100); n.out("brake", aeb); n.out("sos", crash);
    n.alarm("aeb", aeb && !f, "warning", "Obstacle inside braking distance: autonomous emergency braking");
    n.alarm("crash", crash, "critical", "Crash or tilt detected: vehicle stopped");
    n.num("vehicle_speed_cms", speed, "cm/s"); n.num("obstacle_distance_cm", d, "cm", isnan(d) ? "fault" : W(aeb)); n.flag("aeb_triggered", aeb, W(aeb)); n.flag("crash_detected", crash, C(crash));
  }
};
struct Corridor : Module {  // 3.3
  bool pre = false; uint32_t start = 0, last = 0; float clear = 0;
  void step(Node& n) override {
    float d = n.in("approach"); bool f = n.bad(d);
    bool det = n.on("tag") && (f || d < n.par("range_cm", 200));  // tag alone is enough if ranging fails
    if (det) { if (!pre) start = n.now; pre = true; last = n.now; }
    if (pre && n.now - last >= n.par("hold_s", 2) * 1000) { pre = false; clear = (n.now - start) / 1000.0f; }
    bool normalGreen = (n.now / 10000) % 2;
    n.out("em_green", pre || normalGreen); n.out("cross_red", pre || normalGreen); n.out("buzzer", pre);
    n.alarm("corridor_active", pre, "critical", "Emergency vehicle: green corridor active, cross traffic held");
    n.flag("emergency_vehicle_detected", det, C(det)); n.flag("corridor_preempted", pre, C(pre)); n.num("clearance_time_sec", clear, "s");
  }
};

// ───────────── Domain 4: agro ─────────────
struct Drip : Module {  // 4.1
  bool v[2] = {}, dry = false;
  void step(Node& n) override {
    const char* out[] = {"valve1", "valve2"};
    float s[2] = {n.in("soil1"), n.in("soil2")}, t = n.in("temp"); bool rain = n.on("rain");
    n.bad(s[0], s[1], t);
    for (int i = 0; i < 2; i++) {
      v[i] = isnan(s[i]) || rain ? false : below(v[i], s[i], n.par("dry_pct", 35), n.par("wet_pct", 65));
      n.out(out[i], v[i]);
      n.num("soil_moisture_pct", s[i], "percent", isnan(s[i]) ? "fault" : W(s[i] < n.par("alert_pct", 25)), i + 1);
      n.flag("irrigation_valve_open", v[i], "normal", i + 1);
    }
    float lo = fminf(s[0], s[1]);  // fminf ignores a NAN argument
    if (!isnan(lo)) dry = below(dry, lo, n.par("alert_pct", 25), n.par("dry_pct", 35));
    n.alarm("soil_dry", dry, "warning", "Soil moisture critically low");
    n.num("soil_temp_c", t, "celsius", isnan(t) ? "fault" : "normal"); n.flag("rain_detected", rain);
  }
};
struct Greenhouse : Module {  // 4.2
  bool hot = false, grow = false;
  void step(Node& n) override {
    float t = n.in("temp"), h = n.in("hum"), lux = n.in("lux"); n.bad(t, h, lux);
    hot = isnan(t) ? true : above(hot, t, n.par("hot_c", 32), n.par("cool_c", 29));  // ventilate when unsure
    grow = isnan(lux) || n.par("photoperiod", 1) < 1 ? false : below(grow, lux, n.par("lux_on", 200), n.par("lux_off", 300));
    n.out("vent", hot ? 90 : 0); n.out("fan", hot); n.out("grow", grow);
    n.alarm("greenhouse_hot", hot && !isnan(t), "warning", "Greenhouse too hot: vent open, exhaust fan on");
    n.num("air_temp_c", t, "celsius", isnan(t) ? "fault" : W(hot)); n.num("air_humidity_pct", h, "percent", isnan(h) ? "fault" : "normal"); n.num("solar_lux", lux, "lux", isnan(lux) ? "fault" : "normal");
    n.flag("grow_light_on", grow); n.num("vent_angle_deg", hot ? 90 : 0, "deg");
  }
};
struct Fertigation : Module {  // 4.3
  bool dosing = false, seen = false; uint32_t deterAt = 0;
  void step(Node& n) override {
    float tds = n.in("tds"), lux = n.in("lux"); n.bad(tds, lux);
    dosing = isnan(tds) ? false : below(dosing, tds, n.par("tds_low", 800), n.par("tds_ok", 1000));  // no blind dosing
    bool pump = dosing && n.now % 5000 < 1000;  // 1 s pulse every 5 s lets the tank mix
    bool intr = n.on("motion") && (isnan(lux) || lux < n.par("night_lux", 50));
    if (intr) { deterAt = n.now; seen = true; }
    bool det = seen && n.now - deterAt < n.par("deter_s", 10) * 1000;
    n.out("pump", pump); n.out("deter", det);
    n.alarm("intrusion", det, "warning", "Night-time movement at the farm boundary: deterrent on");
    n.num("nutrient_tds_ppm", tds, "ppm", isnan(tds) ? "fault" : W(dosing)); n.flag("dosing_pump_active", dosing); n.flag("perimeter_intrusion", intr, W(intr)); n.flag("deterrent_active", det);
  }
};

// ───────────── Domain 5: grid ─────────────
struct Solar : Module {  // 5.1
  bool grid = false;
  void step(Node& n) override {
    float v = n.in("volts"), a = n.in("amps"), s = n.in("soc"); n.bad(v, a, s);
    grid = isnan(s) ? true : below(grid, s, n.par("cutoff_pct", 20), n.par("reconnect_pct", 30));
    n.out("battery", !grid); n.out("mains", grid);
    n.alarm("deep_discharge", grid && !isnan(s), "warning", "Battery at cutoff: load moved to grid backup");
    n.num("solar_power_w", v * a, "W", isnan(v * a) ? "fault" : "normal"); n.num("battery_soc_pct", s, "percent", isnan(s) ? "fault" : W(grid)); n.text("power_source_mode", grid ? "grid" : "battery");
  }
};
struct Shedding : Module {  // 5.2
  bool s1 = false, s2 = false, low = false;
  void step(Node& n) override {
    float w = n.in("load"), soc = n.in("soc"); bool f = n.bad(w, soc);
    float a = n.par("stage1_w", 120), b = n.par("stage2_w", 140), band = n.par("band_w", 15), r = n.par("reserve_pct", 30);
    if (!isnan(w)) { s1 = above(s1, w, a, a - band); s2 = above(s2, w, b, b - band); }
    if (!isnan(soc)) low = below(low, soc, r, r + 5);
    int stage = f ? 2 : s2 ? 2 : (s1 || low) ? 1 : 0;  // blind = protect the critical load
    n.out("critical", 1); n.out("ev", stage < 1); n.out("hvac", stage < 2);
    n.alarm("load_shedding", stage > 0 && !f, stage > 1 ? "critical" : "warning", "Demand near peak: non-critical loads shed");
    n.num("total_load_w", w, "W", isnan(w) ? "fault" : W(stage > 0)); n.num("shed_stage", stage, "stage", stage > 1 ? "critical" : W(stage > 0));
    n.flag("critical_load_active", true); n.flag("non_critical_load_active", stage < 2);
  }
};
struct Transformer : Module {  // 5.3
  bool trip = false; const char* zone = "none";
  void step(Node& n) override {
    float t = n.in("temp"), a = n.in("amps"); bool f = n.bad(t, a), reset = n.resetPressed();
    bool o1 = n.on("open1"), o2 = n.on("open2"), sh = a > n.par("short_a", 8), hot = t > n.par("trip_c", 95);
    if (o1 || o2 || sh || hot || f) { if (!trip) zone = o1 ? "LINE_1" : o2 ? "LINE_2" : sh ? "FEEDER" : hot ? "CORE" : "SENSOR"; trip = true; }
    else if (reset) { trip = false; zone = "none"; }  // no automatic reclose onto a fault
    n.out("breaker", !trip); n.out("fault", trip);
    n.alarm("breaker_trip", trip, "critical", "Fault detected: breaker open, faulted zone isolated");
    n.num("transformer_temp_c", t, "celsius", isnan(t) ? "fault" : C(hot)); n.flag("line_continuity_ok", !(o1 || o2), C(o1 || o2)); n.flag("breaker_tripped", trip, C(trip)); n.text("fault_zone", zone, C(trip));
  }
};

// ───────────── Domain 6: health & environment ─────────────
struct ColdChain : Module {  // 6.1
  bool cool = false, valid = true; uint32_t lidSince = 0;
  void step(Node& n) override {
    float t = n.in("temp"), h = n.in("hum"); bool lid = n.on("lid"), reset = n.resetPressed(); n.bad(t, h);
    cool = isnan(t) ? true : above(cool, t, n.par("cool_on_c", 6), n.par("cool_off_c", 4));
    if (!lid) lidSince = n.now;
    bool lidLong = n.now - lidSince > n.par("lid_s", 15) * 1000, out = t < n.par("min_c", 2) || t > n.par("max_c", 8);
    if (lidLong || out) valid = false; else if (reset) valid = true;  // stays broken until a new batch is loaded
    n.out("cooler", cool); n.out("buzzer", lidLong || out);
    n.alarm("cold_chain_excursion", lidLong || out, "critical", "Temperature outside 2-8 C or lid open too long");
    n.num("box_temp_c", t, "celsius", isnan(t) ? "fault" : C(out)); n.num("box_humidity_pct", h, "percent", isnan(h) ? "fault" : "normal"); n.flag("lid_open", lid, W(lidLong)); n.flag("cold_chain_valid", valid, C(!valid));
  }
};
struct AirNoise : Module {  // 6.2
  uint32_t okAt = 0; bool alert = false;
  static float aqi(float pm) {  // CPCB PM2.5 breakpoints
    const float c[] = {0, 30, 60, 90, 120, 250, 500}, i[] = {0, 50, 100, 200, 300, 400, 500};
    for (int k = 1; k < 7; k++) if (pm <= c[k]) return i[k - 1] + (pm - c[k - 1]) * (i[k] - i[k - 1]) / (c[k] - c[k - 1]);
    return 500;
  }
  void step(Node& n) override {
    float p = n.in("pm25"), d = n.in("noise"); n.bad(p, d);
    bool over = p > n.par("pm_limit", 60) || d > n.par("noise_limit", 75);
    if (!over) okAt = n.now;
    alert = n.now - okAt > n.par("sustain_s", 60) * 1000;
    n.out("green", !over); n.out("red", alert);
    n.alarm("pollution", alert, "warning", "Air or noise limit exceeded for more than 60 s");
    n.num("pm25_ugm3", p, "ug/m3", isnan(p) ? "fault" : W(p > n.par("pm_limit", 60))); n.num("aqi_index", isnan(p) ? NAN : aqi(p), "aqi", isnan(p) ? "fault" : W(over)); n.num("noise_db", d, "dBA", isnan(d) ? "fault" : W(d > n.par("noise_limit", 75))); n.flag("pollution_alert", alert, W(alert));
  }
};
struct Flood : Module {  // 6.3
  bool pump = false, flood = false;
  void step(Node& n) override {
    float l = n.in("level"); bool f = n.bad(l), rain = n.on("rain");
    if (f) pump = true;  // drain when unsure; the barrier keeps its last position
    else { pump = above(pump, l, n.par("pump_pct", 60), n.par("pump_off_pct", 50)); flood = above(flood, l, n.par("flood_pct", 85), n.par("flood_clear_pct", 75)); }
    int lv = flood ? 2 : pump && !f ? 1 : 0;
    n.out("pump", pump); n.out("barrier", flood ? 90 : 0); n.out("beacon", flood);
    n.alarm("drain_high", lv >= 1, "warning", "Drain above 60%: pump running");
    n.alarm("flood", flood, "critical", "Drain above 85%: barrier down, close the road");
    n.num("drain_level_pct", l, "percent", f ? "fault" : lv == 2 ? "critical" : W(lv == 1)); n.flag("drain_pump_on", pump); n.num("flood_alert_level", lv, "level", lv == 2 ? "critical" : W(lv == 1)); n.flag("rain_detected", rain);
  }
};
}  // namespace

Module* makeModule(const char* id) {
  int k = (id[0] - '0') * 10 + (id[2] - '0');
  switch (k) {
    case 11: return new Classroom; case 12: return new Parking; case 13: return new Energy;
    case 14: return new Water;     case 15: return new Waste;   case 16: return new Safety;
    case 21: return new Machine;   case 22: return new Sorter;  case 23: return new ShopFloor;
    case 31: return new Signal;    case 32: return new Vehicle; case 33: return new Corridor;
    case 41: return new Drip;      case 42: return new Greenhouse; case 43: return new Fertigation;
    case 51: return new Solar;     case 52: return new Shedding;   case 53: return new Transformer;
    case 61: return new ColdChain; case 62: return new AirNoise;   case 63: return new Flood;
  }
  return nullptr;
}
