// Test matrix T1-T4 for every module, run on the real edge logic with a virtual clock (T5 needs the platform:
// see tools/test_platform.mjs). Prints TAB-separated results; T1 messages go to the file in argv[1].
#include <ctime>
#include <map>
#include <string>
#include <vector>
#include "board_gen.h"

using Set = std::vector<std::pair<const char*, float>>;
struct Case { const char* id; Set base, breach; const char *out; float want; const char* alarm; const char* osc; float a, b; Set oscBase; const char* oscOut; const char* fault; const char* safeOut; float safe; };
static const std::vector<Case> CASES = {
  {"1.1", {{"motion",1},{"lux",500},{"temp",25},{"co2",600}}, {{"temp",35},{"co2",1300}}, "fan",1,"poor_air", "temp",29.7f,30.3f,{},"fan", "temp","fan",0},
  {"1.2", {{"slot1",30},{"slot2",30},{"slot3",30},{"car",0}}, {{"slot1",5},{"slot2",5},{"slot3",5}}, "red1",1,"parking_full", "slot1",9.7f,10.3f,{},"red1", "slot1","green1",0},
  {"1.3", {{"volts",12},{"amps",1}}, {{"amps",2.5f}}, "load",0,"overload", "amps",1.95f,2.05f,{},"load", "amps","load",0},
  {"1.4", {{"level",50},{"flow",3},{"outlet",1}}, {{"level",10}}, "pump",1,"low_level", "level",19.5f,20.5f,{},"pump", "level","pump",0},
  {"1.5", {{"fill",40},{"hand",0}}, {{"fill",90}}, "full",1,"collection_required", "fill",79.5f,80.5f,{},"full", "fill","lid",0},
  {"1.6", {{"gas",100},{"temp",28},{"panic",0},{"reset",0}}, {{"gas",600}}, "buzzer",1,"safety_alarm", "gas",395,405,{},"buzzer", "gas","buzzer",0},
  {"2.1", {{"vib",0.4f},{"temp",50}}, {{"temp",90}}, "motor",0,"motor_overheat", "temp",79.5f,80.5f,{},"motor", "temp","motor",0},
  {"2.2", {{"item",0},{"height",5}}, {{"height",8},{"item",1}}, "arm",45,"defect_rejected", "height",5.8f,6.2f,{{"item",1}},"arm", "height","belt",0},
  {"2.3", {{"voc",150},{"curtain",0},{"estop",0}}, {{"voc",500}}, "exhaust",1,"fumes", "voc",395,405,{},"exhaust", "voc","exhaust",1},
  {"3.1", {{"q_north",4},{"q_east",2},{"q_south",2},{"q_west",2}}, {{"q_north",18},{"q_east",18},{"q_south",18},{"q_west",18}}, "n_g",1,"congestion", "q_south",15,17,{{"q_north",20},{"q_east",20},{"q_west",0}},nullptr, "q_north","n_r",0},
  {"3.2", {{"obstacle",100},{"school",0},{"impact",0.1f}}, {{"obstacle",10}}, "motor",0,"aeb", "obstacle",14.7f,15.3f,{},"brake", "obstacle","motor",0},
  {"3.3", {{"tag",0},{"approach",300}}, {{"approach",100},{"tag",1}}, "em_green",1,"corridor_active", "approach",195,205,{{"tag",1}},"buzzer", "approach","buzzer",0},
  {"4.1", {{"soil1",50},{"soil2",50},{"temp",25},{"rain",0}}, {{"soil1",15}}, "valve1",1,"soil_dry", "soil1",34.5f,35.5f,{},"valve1", "soil1","valve1",0},
  {"4.2", {{"temp",26},{"hum",60},{"lux",500}}, {{"temp",36}}, "fan",1,"greenhouse_hot", "temp",31.7f,32.3f,{},"fan", "temp","fan",1},
  {"4.3", {{"tds",1100},{"motion",0},{"lux",300}}, {{"lux",10},{"motion",1}}, "deter",1,"intrusion", "lux",48,52,{{"motion",1}},"deter", "tds","pump",0},
  {"5.1", {{"volts",15},{"amps",1},{"soc",70}}, {{"soc",15}}, "mains",1,"deep_discharge", "soc",19.7f,20.3f,{},"mains", "soc","mains",1},
  {"5.2", {{"load",80},{"soc",80}}, {{"load",150}}, "hvac",0,"load_shedding", "load",139,141,{},"hvac", "load","critical",1},
  {"5.3", {{"temp",60},{"amps",4},{"open1",0},{"open2",0},{"reset",0}}, {{"open1",1}}, "breaker",0,"breaker_trip", "temp",94.5f,95.5f,{},"breaker", "temp","breaker",0},
  {"6.1", {{"temp",5},{"hum",50},{"lid",0},{"reset",0}}, {{"temp",12}}, "cooler",1,"cold_chain_excursion", "temp",5.8f,6.2f,{},"cooler", "temp","cooler",1},
  {"6.2", {{"pm25",30},{"noise",55}}, {{"pm25",120}}, "red",1,"pollution", "pm25",58,62,{},"red", "pm25","red",0},
  {"6.3", {{"level",30},{"rain",0}}, {{"level",90}}, "barrier",90,"flood", "level",84.5f,85.5f,{},"barrier", "level","pump",1},
};
struct TestHal : Hal {
  std::map<std::string, float> in, out; std::map<std::string, std::vector<uint32_t>> seen; std::map<std::string, int> flips;
  std::vector<std::string> alerts; uint32_t now = 0; FILE* log = nullptr; const char* base = "";
  float read(const char* n) override { return in[n]; }
  void write(const char* n, float v) override { if (out.count(n) && out[n] != v) flips[n]++; out[n] = v; }
  void publish(const char* ch, const char* j, bool) override {
    std::string s(j); if (!strcmp(ch, "alerts")) alerts.push_back(s);
    auto a = s.find("\"metric\":\"") + 10; std::string key = std::string(ch) + ":" + s.substr(a, s.find('"', a) - a);
    auto t = s.find("\"index\":"); if (t != std::string::npos) key += s.substr(t + 8, 1);
    seen[key].push_back(now); if (log) fprintf(log, "%s/%s %s\n", base, ch, j);
  }
  void isoTime(char* b, size_t n) override { time_t t = time(nullptr); strftime(b, n, "%Y-%m-%dT%H:%M:%SZ", gmtime(&t)); }
};
struct Bench {
  TestHal h; Node n; Module* m;
  Bench(const Identity& i, const Set& base) : n(i, h), m(makeModule(i.id)) { h.base = i.base; h.now = 60000; apply(base); n.begin(h.now); }
  ~Bench() { delete m; }
  void apply(const Set& s) { for (auto& p : s) h.in[p.first] = p.second; }
  void run(uint32_t ms) { for (uint32_t t = 0; t < ms; t += 50) { h.now += 50; n.now = h.now; m->step(n); n.flush(); } }
};
int main(int argc, char** argv) {
  FILE* log = argc > 1 ? fopen(argv[1], "w") : nullptr; int bad = 0;
  auto row = [&](const char* id, const char* t, bool ok, const std::string& note) { printf("%s\t%s\t%s\t%s\n", id, t, ok ? "PASS" : "FAIL", note.c_str()); bad += !ok; };
  char b[200];
  for (auto& i : IDENTITIES) for (auto& c : CASES) {
    if (strcmp(i.id, c.id)) continue;
    { Bench x(i, c.base); x.h.log = log; x.run(300000);
      uint32_t gap = 0; int msgs = 0;
      for (auto& s : x.h.seen) { msgs += s.second.size(); if (s.first.rfind("telemetry", 0) == 0) for (size_t k = 1; k < s.second.size(); k++) gap = std::max(gap, s.second[k] - s.second[k - 1]); }
      snprintf(b, sizeof b, "5 min simulated: %d messages, longest telemetry gap %.1f s, %zu alerts", msgs, gap / 1000.0, x.h.alerts.size());
      row(c.id, "T1", gap <= 15000 && gap >= 1 && x.h.alerts.empty(), b); }
    { Bench x(i, c.base); x.run(3000); x.apply(c.breach); int act = -1, al = -1; std::string want = std::string("\"metric\":\"") + c.alarm + "\",\"value\":true";
      for (int t = 50; t <= 65000 && (act < 0 || al < 0); t += 50) { x.run(50); if (act < 0 && x.h.out[c.out] == c.want) act = t; for (auto& a : x.h.alerts) if (al < 0 && a.find(want) != std::string::npos) al = t; }
      snprintf(b, sizeof b, "%s -> %g after %d ms; QoS 1 alert '%s' after %d ms", c.out, c.want, act, c.alarm, al);
      int lim = !strcmp(c.id, "6.2") ? 61000 : 200; row(c.id, "T2", act > 0 && al > 0 && act <= lim && al <= lim, b); }
    { Bench x(i, c.base); x.apply(c.oscBase); x.run(3000); x.h.flips.clear(); x.h.alerts.clear();
      for (int k = 0; k < 60; k++) { x.h.in[c.osc] = k % 2 ? c.b : c.a; x.run(500); }
      int fl = c.oscOut ? x.h.flips[c.oscOut] : 0, repeats = 0;  // an alert type may fire once, never flap
      std::map<std::string, int> types;
      for (auto& a : x.h.alerts) { auto p = a.find("\"metric\":\""); if (++types[a.substr(p, a.find(',', p) - p)] > 1) repeats++; }
      snprintf(b, sizeof b, "%s swung %g/%g 60 times: %s switched %d time(s), %d repeated alert(s)", c.osc, c.a, c.b, c.oscOut ? c.oscOut : "alarm", fl, repeats);
      row(c.id, "T3", fl <= 1 && repeats == 0, b); }
    { Bench x(i, c.base); x.run(3000); float keep = x.h.in[c.fault]; x.h.in[c.fault] = NAN; x.run(2000);
      bool warned = x.n.alarmActive("sensor_fault"), safe = x.h.out[c.safeOut] == c.safe; float held = x.h.out[c.safeOut]; x.h.in[c.fault] = keep; x.run(2000); bool rec = !x.n.alarmActive("sensor_fault");
      snprintf(b, sizeof b, "%s disconnected: %s held at %g, warning %s; %s after reconnecting", c.fault, c.safeOut, held, warned ? "raised" : "MISSING", rec ? "recovered" : "NOT recovered");
      row(c.id, "T4", warned && safe && rec, b); }
  }
  if (log) fclose(log);
  return bad ? 1 : 0;
}
