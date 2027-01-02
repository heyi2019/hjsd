// 文档级指标独立于操作计时。只在本地巡检上下文注入，不打包到应用。
import { readFileSync } from "node:fs";
import { policy, valid } from "./metrics.mjs";

function monitor() {
  if (window !== window.top) return;
  const values = {};
  const update = ({ name, value, entries }) => {
    values[name] = value;
    if (name === "INP") values.inpStart = entries[0]?.startTime;
  };
  const options = { reportAllChanges: true };
  webVitals.onLCP(update, options);
  webVitals.onCLS(update, options);
  webVitals.onINP(update, { ...options, durationThreshold: 16 });
  const tasks = [];
  const actions = [];
  window.auditAction = action => actions.push(action);
  const record = entries => {
    for (const { startTime, duration } of entries) tasks.push({ startTime, duration });
  };
  const supported = PerformanceObserver.supportedEntryTypes.includes("longtask");
  const observer = new PerformanceObserver(list => record(list.getEntries()));
  if (supported) observer.observe({ type: "longtask", buffered: true });
  window.auditExperience = () => {
    record(observer.takeRecords());
    return { ...values, actions, timeOrigin: performance.timeOrigin, tasks: supported ? tasks : null };
  };
}

export async function trackExperience(page) {
  const library = readFileSync(new URL("web-vitals.iife.js", import.meta.resolve("web-vitals")), "utf8");
  await page.addInitScript({ content: library + "\n;(" + monitor.toString() + ")();" });
  const session = await page.context().newCDPSession(page);
  const heap = [];
  return {
    async checkpoint(center) {
      const usage = await session.send("Runtime.getHeapUsage").catch(() => null);
      heap.push({ center, bytes: usage?.usedSize ?? null, at: await page.evaluate(() => performance.now()) });
    },
    async finish() {
      const values = await page.evaluate(() => window.auditExperience?.());
      return { ...values, heap: heap.splice(0) };
    },
  };
}

// Hash 切换可能沿用冷启动文档。原始快照保留累计值，报告只统计两次快照之间新增的任务。
export function phaseTasks(sample, samples) {
  if (!sample?.tasks) return null;
  const cold = sample.phase === "巡检" && samples.find(other => other.phase === "冷启动"
    && other.device === sample.device && other.round === sample.round && other.timeOrigin === sample.timeOrigin);
  const prior = cold?.tasks;
  // 首版样本没有 timeOrigin，只有起始时刻和时长逐条一致才去掉公共前缀。
  const shared = prior?.every((task, i) => task.startTime === sample.tasks[i]?.startTime
    && task.duration === sample.tasks[i]?.duration);
  return sample.tasks.slice(shared ? prior.length : 0).filter(task => task.duration > policy.longTaskMs);
}

// 仅标注同一文档内相交的操作窗口，不能用前一次点击推断后台任务来源。
export function taskWindow(sample, task) {
  const matches = sample.actions?.filter(a => a.start < task.startTime + task.duration && a.end > task.startTime);
  return matches?.map(a => [a.center, a.label, a.phase].filter(Boolean).join(" / ")).join("、") || "未归属";
}

// 无点击的局部巡检不要求 INP。
export function experienceChecks(samples, config) {
  const checks = [];
  const phases = config.targets.includes("workbench") ? ["冷启动", "巡检"] : ["巡检"];
  for (let round = 1; round <= config.rounds; round++) for (const device of ["PC", "H5"]) {
    for (const phase of phases) {
      const matches = samples.filter(s => s.device === device && s.round === round && s.phase === phase);
      const s = matches[0];
      const missing = [], warnings = [];
      const cold = phase === "冷启动";
      if (matches.length !== 1) missing.push("文档");
      for (const [name, limit] of [["CLS", policy.cls], [cold ? "LCP" : "INP", cold ? policy.lcpMs : policy.inpMs]]) {
        if (name === "INP" && s?.interactions === 0 && config.pages) continue;
        if (!valid(s?.[name])) missing.push(name);
        else if (s[name] > limit) warnings.push(name + " 超标");
      }
      if (!Array.isArray(s?.tasks) || s.tasks.some(t => !valid(t.duration) || !valid(t.startTime))) missing.push("长任务");
      if (!cold) {
        const expected = ["起点", ...config.targets];
        if (s?.heap?.length !== expected.length || s.heap.some((h,i) => h.center !== expected[i] || !valid(h.bytes))) {
          missing.push("JS 堆");
        }
      }
      if (!valid(s?.errors)) missing.push("脚本异常计数");
      if (missing.length) warnings.push(missing.join("、") + " 缺测");
      if (s?.errors) warnings.push("脚本异常");
      checks.push({ device, round, phase, metric: "experience", id: device + " · " + phase + "体验",
        failed: !!missing.length || !!s?.errors, warnings });
    }
  }
  return checks;
}
