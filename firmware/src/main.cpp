// ESP32 entry point. MODULE_ID (build flag) selects which module this board runs.
//   loop()  : sensors -> edge logic -> actuators, every 50 ms; never waits for the network
//   netTask : Wi-Fi, clock and MQTT on the other core; reconnects on its own
#include <Arduino.h>
#include <DHTesp.h>
#include <ESP32Servo.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <Wire.h>
#include <time.h>
#include "board_gen.h"
#include "secrets.h"

#ifndef MODULE_ID
#error "Build with -DMODULE_ID=\"1.1\" (see platformio.ini)"
#endif

struct Msg { char channel[12]; char json[420]; bool qos1; };
struct Cmd { char line[64]; };
static QueueHandle_t outbox, inbox;
static const Identity* ident;

static float luxFromAdc(int raw) {  // Wokwi photoresistor module: gamma 0.7, 50 kOhm at 10 lux, 10 k series
  float v = raw / 4095.0f * 3.3f;
  if (v <= 0.001f || v >= 3.299f) return NAN;  // rail = open or shorted wire
  float ohms = 10000 * v / (3.3f - v);
  return powf(50 * 1e3f * powf(10, 0.7f) / ohms, 1 / 0.7f);
}
static float ntcFromAdc(int raw) {  // 10 k NTC, beta 3950
  if (raw < 5 || raw > 4090) return NAN;
  return 1 / (logf(1 / (4095.0f / raw - 1)) / 3950 + 1 / 298.15f) - 273.15f;
}

struct BoardHal : Hal {
  struct Cache { float v; uint32_t at; bool ok; };
  Cache cache[24] = {};
  Servo servos[2]; int servoPin[2] = {-1, -1};
  DHTesp dht;

  void begin() {
    analogReadResolution(12);
    int s = 0;
    for (auto& p : PINS) {
      if (strcmp(p.id, MODULE_ID)) continue;
      switch (p.kind) {
        case DIN: pinMode(p.pin, INPUT_PULLDOWN); break;
        case DHT_T: case DHT_H: dht.setup(p.pin, DHTesp::DHT22); break;
        case SONAR: pinMode(p.pin, OUTPUT); pinMode(p.pin2, INPUT); break;
        case MPU: Wire.begin(p.pin, p.pin2); Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.write(0); Wire.endTransmission();
                  Wire.beginTransmission(0x68); Wire.write(0x1C); Wire.write(0x10); Wire.endTransmission(); break;  // +-8 g
        case LED: case RELAY: case BUZZER: pinMode(p.pin, OUTPUT); break;
        case SERVO: if (s < 2) { servos[s].attach(p.pin, 500, 2400); servoPin[s++] = p.pin; } break;
        default: break;
      }
    }
  }
  float raw(const Pin& p) {
    switch (p.kind) {
      case DIN: return digitalRead(p.pin);
      case ADC: { int r = analogRead(p.pin); return p.y0 + (r - p.x0) * (p.y1 - p.y0) / (p.x1 - p.x0); }
      case LDR: return luxFromAdc(analogRead(p.pin));
      case NTC: return ntcFromAdc(analogRead(p.pin));
      case DHT_T: return dht.getTemperature();
      case DHT_H: return dht.getHumidity();
      case SONAR: {
        digitalWrite(p.pin, LOW); delayMicroseconds(2); digitalWrite(p.pin, HIGH); delayMicroseconds(10); digitalWrite(p.pin, LOW);
        unsigned long us = pulseIn(p.pin2, HIGH, 25000);
        if (!us) return NAN;
        float v = p.y0 + (us * 0.017f - p.x0) * (p.y1 - p.y0) / (p.x1 - p.x0);
        return p.x1 != 1 ? constrain(v, 0.0f, 100.0f) : v;  // calibrated channels are percentages
      }
      case MPU: {
        Wire.beginTransmission(0x68); Wire.write(0x3B);
        if (Wire.endTransmission(false) || Wire.requestFrom(0x68, 6) != 6) return NAN;
        float s = 0;
        for (int i = 0; i < 3; i++) { int16_t a = Wire.read() << 8; a |= Wire.read(); s += sq(a / 4096.0f); }
        return fabsf(sqrtf(s) - 1);  // remove gravity
      }
      default: return NAN;
    }
  }
  float read(const char* name) override {
    int i = 0;
    for (auto& p : PINS) {
      if (strcmp(p.id, MODULE_ID)) continue;
      if (strcmp(p.name, name)) { i++; continue; }
      uint32_t every = p.kind == DHT_T || p.kind == DHT_H ? 2000 : p.kind == SONAR || p.kind == MPU ? 200 : 0;
      Cache& c = cache[i];
      if (!c.ok || millis() - c.at >= every) c = {raw(p), millis(), true};
      return c.v;
    }
    return 0;  // input not fitted on this board
  }
  void write(const char* name, float v) override {
    for (auto& p : PINS) {
      if (strcmp(p.id, MODULE_ID) || strcmp(p.name, name)) continue;
      if (p.kind == SERVO) { for (int k = 0; k < 2; k++) if (servoPin[k] == p.pin) servos[k].write((int)v); }
      else if (v > 0 && v < 1) analogWrite(p.pin, (int)(v * 255));
      else digitalWrite(p.pin, v > 0.5f);
    }
  }
  void publish(const char* ch, const char* json, bool qos1) override {
    Msg m; snprintf(m.channel, sizeof m.channel, "%s", ch); snprintf(m.json, sizeof m.json, "%s", json); m.qos1 = qos1;
    // Keep the newest data when the network is down: drop the oldest message if the outbox is full.
    if (!xQueueSend(outbox, &m, 0)) { Msg old; xQueueReceive(outbox, &old, 0); xQueueSend(outbox, &m, 0); }
    Serial.printf("[PUB] %s/%s %s\n", ident->base, ch, json);
  }
  void isoTime(char* b, size_t n) override {
    time_t t = time(nullptr); struct tm tm; gmtime_r(&t, &tm);
    strftime(b, n, "%Y-%m-%dT%H:%M:%SZ", &tm);
  }
};

static WiFiClient net;
static PubSubClient mqtt(net);

// PubSubClient only sends QoS 0, so alerts are written as a raw MQTT 3.1.1 QoS 1 PUBLISH packet.
static bool publishQos1(const char* topic, const char* body) {
  static uint16_t pid = 0; if (!++pid) pid = 1;
  size_t tl = strlen(topic), bl = strlen(body), len = 2 + tl + 2 + bl; uint8_t h[5]; int k = 0;
  h[k++] = 0x32;
  do { uint8_t b = len % 128; len /= 128; h[k++] = len ? b | 128 : b; } while (len);
  uint8_t t[2] = {uint8_t(tl >> 8), uint8_t(tl)}, id[2] = {uint8_t(pid >> 8), uint8_t(pid)};
  return net.write(h, k) && net.write(t, 2) && net.write((const uint8_t*)topic, tl) && net.write(id, 2) && net.write((const uint8_t*)body, bl) == bl;
}
static void onMessage(char*, uint8_t* p, unsigned n) {  // {"cmd":"set temp 35"}
  Cmd c = {}; char b[128]; n = min(n, (unsigned)sizeof b - 1); memcpy(b, p, n); b[n] = 0;
  char* s = strstr(b, "\"cmd\":\""); if (!s) return;
  s += 7; char* e = strchr(s, '"'); if (!e) return; *e = 0;
  snprintf(c.line, sizeof c.line, "%s", s); xQueueSend(inbox, &c, 0);
}
// Messages queued before the clock was set carry a 1970 time, which the platform rejects: stamp them now.
static void fixTimestamp(char* json) {
  char* t = strstr(json, "\"timestamp\":\"1970-");
  if (!t) return;
  char now[24]; time_t s = time(nullptr); struct tm tm; gmtime_r(&s, &tm);
  strftime(now, sizeof now, "%Y-%m-%dT%H:%M:%SZ", &tm);
  memcpy(t + 13, now, 20);
}
static void netTask(void*) {
  WiFi.mode(WIFI_STA); WiFi.begin(WIFI_SSID, WIFI_PASS);
  configTime(0, 0, "pool.ntp.org");
  mqtt.setServer(MQTT_HOST, MQTT_PORT); mqtt.setBufferSize(640); mqtt.setCallback(onMessage);
  char topic[140];
  for (;;) {
    if (WiFi.status() == WL_CONNECTED && !mqtt.connected() && time(nullptr) > 1700000000) {
      if (mqtt.connect(ident->device, MQTT_USER, MQTT_PASS)) {
        snprintf(topic, sizeof topic, "%s/command", ident->base); mqtt.subscribe(topic, 1);
        Serial.println("[NET] MQTT connected");
      } else vTaskDelay(pdMS_TO_TICKS(3000));
    }
    Msg m;
    while (mqtt.connected() && xQueuePeek(outbox, &m, 0)) {
      fixTimestamp(m.json);
      snprintf(topic, sizeof topic, "%s/%s", ident->base, m.channel);
      if (!(m.qos1 ? publishQos1(topic, m.json) : mqtt.publish(topic, m.json))) break;
      xQueueReceive(outbox, &m, 0);
    }
    mqtt.loop();
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

static BoardHal hal;
static Node* node;
static Module* module_;

void setup() {
  Serial.begin(115200);
  for (auto& i : IDENTITIES) if (!strcmp(i.id, MODULE_ID)) ident = &i;
  outbox = xQueueCreate(24, sizeof(Msg)); inbox = xQueueCreate(8, sizeof(Cmd));
  hal.begin();
  node = new Node(*ident, hal); module_ = makeModule(MODULE_ID);
  node->begin(millis());
  xTaskCreatePinnedToCore(netTask, "net", 8192, nullptr, 1, nullptr, 0);
  Serial.printf("[BOOT] %s module %s ready\n", ident->device, ident->module);
}
void loop() {
  static char buf[64]; static size_t len = 0;
  while (Serial.available()) {  // the serial console takes the same commands as the MQTT command topic
    char c = Serial.read();
    if (c == '\n' || c == '\r') { buf[len] = 0; if (len) Serial.printf("[CMD] %s -> %s\n", buf, node->command(buf) ? "ok" : "unknown"); len = 0; }
    else if (len < sizeof buf - 1) buf[len++] = c;
  }
  Cmd c; while (xQueueReceive(inbox, &c, 0)) node->command(c.line);
  node->now = millis();
  module_->step(*node); node->flush();
  delay(50);
}
