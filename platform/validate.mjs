// Schema check for every incoming message (v1.0 campus or v2.0 city). Returns {ok, msg} or {ok:false, code, detail}.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const STATUS = new Set(["normal", "warning", "critical", "fault"]);
const MAX_SKEW_MS = 10 * 60 * 1000;

export function makeValidator(P) {
  const byDevice = new Map(P.modules.map((m) => [m.device, m]));
  const modules = new Set(P.modules.map((m) => m.module)), domains = new Set(P.modules.map((m) => m.domain));
  const required = P.campus
    ? ["schema_version", "campus_id", "module", "building_id", "zone_id", "device_id", "timestamp", "metric", "value", "unit", "status"]
    : ["schema_version", "city_id", "domain", "module", "zone_id", "device_id", "timestamp", "metric", "value", "unit", "status"];
  const allowed = new Set([...required, "tags", "message"]);
  const no = (code, detail) => ({ ok: false, code, detail });

  return (topic, payload, now = Date.now()) => {
    let d; try { d = JSON.parse(payload.toString()); } catch { return no("MALFORMED_JSON", "payload is not JSON"); }
    if (!d || typeof d !== "object" || Array.isArray(d)) return no("MALFORMED_JSON", "payload is not an object");
    for (const k of required) if (d[k] === undefined || d[k] === null || d[k] === "") return no("MISSING_FIELD", k);
    for (const k of Object.keys(d)) if (!allowed.has(k)) return no("UNKNOWN_FIELD", k);
    if (d.schema_version !== (P.campus ? "1.0" : "2.0")) return no("BAD_VERSION", String(d.schema_version));
    if (!P.campus && !domains.has(d.domain)) return no("UNKNOWN_DOMAIN", String(d.domain));
    if (!modules.has(d.module)) return no("UNKNOWN_MODULE", String(d.module));
    const m = byDevice.get(d.device_id);
    if (!m) return no("UNKNOWN_DEVICE", String(d.device_id));
    const channel = topic.slice(topic.lastIndexOf("/") + 1);
    if (topic !== `${m.base}/${channel}` || !["telemetry", "status", "alerts"].includes(channel) || d.module !== m.module || d.zone_id !== m.zone) return no("TOPIC_MISMATCH", topic);
    if (typeof d.timestamp !== "string" || !ISO.test(d.timestamp) || Number.isNaN(Date.parse(d.timestamp))) return no("BAD_TIMESTAMP", String(d.timestamp));
    if (Math.abs(Date.parse(d.timestamp) - now) > MAX_SKEW_MS) return no("BAD_TIMESTAMP", "more than 10 minutes from server time");
    if (!STATUS.has(d.status)) return no("BAD_STATUS", String(d.status));
    if (channel === "telemetry") {
      const spec = m.metrics[d.metric]; if (!spec) return no("UNKNOWN_METRIC", String(d.metric));
      const [unit, lo, hi] = spec;
      if (d.unit !== unit) return no("BAD_UNIT", `${d.metric}: ${d.unit}`);
      if (typeof d.value !== (unit === "bool" ? "boolean" : unit === "text" ? "string" : "number")) return no("BAD_TYPE", d.metric);
      if (typeof d.value === "number" && (d.value < lo || d.value > hi)) return no("OUT_OF_RANGE", `${d.metric}=${d.value}`);
    } else if (typeof d.value !== "boolean") return no("BAD_TYPE", d.metric);
    return { ok: true, channel, module: m, data: d };
  };
}
