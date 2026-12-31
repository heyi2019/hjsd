import { readFileSync } from "node:fs";

export const policy = JSON.parse(readFileSync(new URL("./metrics.json", import.meta.url), "utf8"));
export const valid = x => Number.isFinite(x) && x >= 0;
export const deviceOf = width => width <= 640 ? "H5" : "PC";

export function evaluate(metric, device, value) {
  const limit = policy.targets[metric]?.[device];
  if (!limit) throw Error("未配置性能目标 " + metric + "/" + device);
  if (!valid(value)) return { limit, grade: "缺测", excess: null };
  const { excellent, pass } = policy.grades;
  const grade = value <= excellent * limit ? "优秀" : value <= limit ? "建议" : value <= pass * limit ? "及格" : "不及格";
  return { limit, grade, excess: Number(Math.max(0, value - limit).toFixed(6)) };
}

export function stats(samples) {
  const values = samples.filter(valid).sort((a,b) => a-b);
  const n = values.length;
  const percentile = p => n >= policy.minimumSamples[p] ? values[Math.ceil(n * p / 100) - 1] : null;
  return { n, failed: samples.length - n, max: values.at(-1),
    median: n ? (values[Math.floor((n-1)/2)] + values[Math.floor(n/2)]) / 2 : null,
    p50: percentile(50), p95: percentile(95), p99: percentile(99) };
}

export const sqlNames = { sql: "SQL 条数", dbMs: "累计 SQL ms", slowestMs: "最慢 SQL ms", checkoutMs: "获取连接 ms" };
export function sqlWarnings(request) {
  return Object.entries(policy.sql).flatMap(([key, limit]) => {
    const value = request[key];
    if (!valid(value)) return [sqlNames[key] + " 未采集"];
    return value > limit ? [sqlNames[key] + " " + value + " > " + limit] : [];
  });
}
