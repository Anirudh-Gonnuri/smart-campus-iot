// Shared runtime for every module: sensor access with overrides, telemetry cache, alarms and JSON.
// Plain C++ (no Arduino calls), so the ESP32 firmware, the virtual fleet and the tests run the same code.
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct Identity {
  const char *id, *domain, *module, *building, *zone, *device, *base;  // building is "" on schema v2.0
};

// What the runtime needs from the outside world.
struct Hal {
  virtual float read(const char* input) = 0;  // engineering units, NAN when the sensor has failed
  virtual void write(const char* output, float value) = 0;
  virtual void publish(const char* channel, const char* json, bool qos1) = 0;
  virtual void isoTime(char* buf, size_t n) = 0;
};

class Node {
 public:
  Node(const Identity& id, Hal& hal) : id_(id), hal_(hal) {}
  uint32_t now = 0;

  // ---- used by module logic ----
  float in(const char* name) {
    Slot* s = find(over_, name);
    if (s) return s->v;
    return hal_.read(name);
  }
  bool on(const char* name) { return in(name) > 0.5f; }
  float par(const char* name, float def) {
    Slot* s = find(par_, name);
    return s ? s->v : def;
  }
  bool resetPressed() {
    bool r = reset_ || on("reset");
    reset_ = false;
    return r;
  }
  void out(const char* name, float v) { hal_.write(name, v); }

  // Latest value of a metric. Discrete values are published at once when they change; all go out periodically.
  void num(const char* name, float v, const char* unit, const char* status = "normal", int tag = 0) { store(name, v, "", unit, status, tag, false); }
  void flag(const char* name, bool v, const char* status = "normal", int tag = 0) { store(name, v, "", "bool", status, tag, true); }
  void text(const char* name, const char* v, const char* status = "normal") { store(name, 0, v, "text", status, 0, true); }

  // Level-triggered alarm: publishes once when it becomes active and once when it clears.
  void alarm(const char* type, bool active, const char* severity, const char* msg) {
    int free = -1;
    for (int i = 0; i < ALARMS; i++) {
      if (alarms_[i].type && !strcmp(alarms_[i].type, type)) {
        if (alarms_[i].active != active) { alarms_[i].active = active; sendAlert(type, active, severity, msg); }
        return;
      }
      if (!alarms_[i].type && free < 0) free = i;
    }
    if (free < 0) return;
    alarms_[free] = {type, active};
    if (active) sendAlert(type, true, severity, msg);
  }
  bool alarmActive(const char* type) {
    for (auto& a : alarms_) if (a.type && !strcmp(a.type, type)) return a.active;
    return false;
  }
  // Returns true when the reading is unusable, and raises/clears the shared sensor_fault warning.
  bool bad(float a, float b = 0, float c = 0, float d = 0) {
    bool f = isnan(a) || isnan(b) || isnan(c) || isnan(d);
    alarm("sensor_fault", f, "warning", "Sensor reading invalid; module is in its safe state");
    return f;
  }

  // ---- called by the runtime ----
  void begin(uint32_t t) { lastTele_ = t - TELEMETRY_MS + 1000; lastBeat_ = t - HEARTBEAT_MS; }
  void flush() {
    if (now - lastBeat_ >= HEARTBEAT_MS) { lastBeat_ = now; Metric m = {}; m.name = "device_online"; m.unit = "bool"; m.v = 1; copy(m.status, "normal"); send("status", m, false); }
    bool all = now - lastTele_ >= TELEMETRY_MS;
    if (all) lastTele_ = now;
    for (int i = 0; i < count_; i++)
      if (all || metrics_[i].dirty) { metrics_[i].dirty = false; send("telemetry", metrics_[i], false); }
  }
  // Commands: set <input> <v> | fault <input> | auto <input|all> | param <name> <v> | reset
  bool command(const char* line) {
    char cmd[12] = "", name[20] = ""; float v = 0;
    int n = sscanf(line, "%11s %19s %f", cmd, name, &v);
    if (!strcmp(cmd, "reset")) return reset_ = true;
    if (n >= 3 && !strcmp(cmd, "set")) return put(over_, name, v);
    if (n >= 2 && !strcmp(cmd, "fault")) return put(over_, name, NAN);
    if (n >= 3 && !strcmp(cmd, "param")) return put(par_, name, v);
    if (n >= 2 && !strcmp(cmd, "auto")) {
      for (auto& s : over_) if (!strcmp(name, "all") || !strcmp(s.name, name)) s.name[0] = 0;
      return true;
    }
    return false;
  }
  const Identity& identity() const { return id_; }
  static const uint32_t TELEMETRY_MS = 10000, HEARTBEAT_MS = 30000;

 private:
  static const int SLOTS = 16, METRICS = 16, ALARMS = 8;
  struct Slot { char name[20]; float v; };
  struct Metric { const char* name; const char* unit; float v; char txt[16]; char status[10]; int tag; bool discrete, dirty; };
  struct Alarm { const char* type; bool active; };

  static void copy(char (&d)[10], const char* s) { snprintf(d, sizeof d, "%s", s); }
  Slot* find(Slot* a, const char* n) { for (int i = 0; i < SLOTS; i++) if (a[i].name[0] && !strcmp(a[i].name, n)) return &a[i]; return nullptr; }
  bool put(Slot* a, const char* n, float v) {
    Slot* s = find(a, n);
    for (int i = 0; !s && i < SLOTS; i++) if (!a[i].name[0]) s = &a[i];
    if (!s) return false;
    snprintf(s->name, sizeof s->name, "%s", n); s->v = v;
    return true;
  }
  void store(const char* name, float v, const char* txt, const char* unit, const char* status, int tag, bool discrete) {
    Metric* m = nullptr;
    for (int i = 0; i < count_; i++) if (metrics_[i].tag == tag && !strcmp(metrics_[i].name, name)) m = &metrics_[i];
    bool isNew = !m;
    if (!m) { if (count_ == METRICS) return; m = &metrics_[count_++]; }
    bool changed = isNew || strcmp(m->status, status) || (discrete && (m->v != v || strcmp(m->txt, txt)));
    m->name = name; m->unit = unit; m->tag = tag; m->discrete = discrete; m->v = v;
    snprintf(m->txt, sizeof m->txt, "%s", txt); copy(m->status, status);
    if (changed) m->dirty = true;
  }
  int head(char* b, size_t n) {
    char ts[32]; hal_.isoTime(ts, sizeof ts);
    if (id_.building[0])
      return snprintf(b, n, "{\"schema_version\":\"1.0\",\"campus_id\":\"CHRIST-DEMO\",\"module\":\"%s\",\"building_id\":\"%s\",\"zone_id\":\"%s\",\"device_id\":\"%s\",\"timestamp\":\"%s\"", id_.module, id_.building, id_.zone, id_.device, ts);
    return snprintf(b, n, "{\"schema_version\":\"2.0\",\"city_id\":\"CHRIST-SMART-CITY\",\"domain\":\"%s\",\"module\":\"%s\",\"zone_id\":\"%s\",\"device_id\":\"%s\",\"timestamp\":\"%s\"", id_.domain, id_.module, id_.zone, id_.device, ts);
  }
  const char* unitFor(const char* u) { return id_.building[0] && !strcmp(u, "celsius") ? "C" : u; }
  void send(const char* channel, const Metric& m, bool qos1) {
    if (isnan(m.v)) return;  // never publish an invalid number; the status metric and alert carry the fault
    char b[512], val[24];
    if (!strcmp(m.unit, "bool")) snprintf(val, sizeof val, "%s", m.v > 0.5f ? "true" : "false");
    else if (!strcmp(m.unit, "text")) snprintf(val, sizeof val, "\"%s\"", m.txt);
    else snprintf(val, sizeof val, fabsf(m.v) < 1 ? "%.5f" : "%.2f", m.v);
    int k = head(b, sizeof b);
    k += snprintf(b + k, sizeof b - k, ",\"metric\":\"%s\",\"value\":%s,\"unit\":\"%s\",\"status\":\"%s\"", m.name, val, unitFor(m.unit), m.status);
    if (m.tag) k += snprintf(b + k, sizeof b - k, ",\"tags\":{\"index\":%d}", m.tag);
    snprintf(b + k, sizeof b - k, "}");
    hal_.publish(channel, b, qos1);
  }
  void sendAlert(const char* type, bool active, const char* sev, const char* msg) {
    char b[512]; int k = head(b, sizeof b);
    snprintf(b + k, sizeof b - k, ",\"metric\":\"%s\",\"value\":%s,\"unit\":\"bool\",\"status\":\"%s\",\"message\":\"%s\"}", type, active ? "true" : "false", active ? sev : "normal", msg);
    hal_.publish("alerts", b, true);
  }

  Identity id_;
  Hal& hal_;
  Slot over_[SLOTS] = {}, par_[SLOTS] = {};
  Metric metrics_[METRICS] = {};
  Alarm alarms_[ALARMS] = {};
  int count_ = 0;
  bool reset_ = false;
  uint32_t lastTele_ = 0, lastBeat_ = 0;
};

struct Module {
  virtual ~Module() {}
  virtual void step(Node& n) = 0;  // called every 50 ms
};
Module* makeModule(const char* id);  // "1.1" .. "6.3"
