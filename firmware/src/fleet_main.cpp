// Virtual fleet: the real edge logic of every module, compiled for the PC, with simulated sensors.
// stdout: <device> TAB <channel> TAB <qos> TAB <json>      stdin: <device> <command>
#include <chrono>
#include <fcntl.h>
#include <iostream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>
#include "board_gen.h"

struct SimHal : Hal {
  const Identity& id; int k; uint32_t& now;
  SimHal(const Identity& i, int k, uint32_t& n) : id(i), k(k), now(n) {}
  float read(const char* name) override {
    int j = 0;
    for (auto& p : PINS) {
      j++;
      if (strcmp(p.id, id.id) || strcmp(p.name, name)) continue;
      float t = now / 1000.0f + k * 37 + j * 11, ph = p.period > 0 ? fmodf(t, p.period) / p.period : 0;
      if (p.kind == DIN) return p.period > 0 ? ph < p.lo : p.lo;
      float mid = (p.lo + p.hi) / 2, amp = (p.hi - p.lo) / 2, noise = (rand() % 200 - 100) / 100.0f * amp * 0.02f;
      return mid + amp * sinf(ph * 6.2832f) + noise;
    }
    return 0;
  }
  void write(const char*, float) override {}
  void publish(const char* ch, const char* json, bool q) override { printf("%s\t%s\t%d\t%s\n", id.device, ch, q, json); }
  void isoTime(char* b, size_t n) override { time_t t = time(nullptr); strftime(b, n, "%Y-%m-%dT%H:%M:%SZ", gmtime(&t)); }
};
int main() {
  setvbuf(stdout, nullptr, _IOLBF, 0);
  fcntl(0, F_SETFL, O_NONBLOCK);
  static uint32_t now = 0;
  struct Unit { SimHal* h; Node* n; Module* m; };
  std::vector<Unit> fleet; int k = 0;
  for (auto& i : IDENTITIES) { auto* h = new SimHal(i, k++, now); auto* n = new Node(i, *h); n->begin(k * 300); fleet.push_back({h, n, makeModule(i.id)}); }
  auto t0 = std::chrono::steady_clock::now(); std::string line;
  for (;;) {
    char c; ssize_t r;
    while ((r = read(0, &c, 1)) == 1) {
      if (c != '\n') { line += c; continue; }
      auto sp = line.find(' ');
      if (sp != std::string::npos) for (auto& u : fleet) if (line.substr(0, sp) == u.n->identity().device) u.n->command(line.c_str() + sp + 1);
      line.clear();
    }
    if (r == 0) return 0;  // parent closed the pipe
    now = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count() + 10000;
    for (auto& u : fleet) { u.n->now = now; u.m->step(*u.n); u.n->flush(); }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
}
