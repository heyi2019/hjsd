import { experienceChecks, phaseTasks, taskWindow } from "./experience.mjs";
import { evaluate, policy, sqlWarnings, stats, valid } from "./metrics.mjs";

const clean = x => String(x ?? "—").replace(/[|\r\n<]/g, " ").replaceAll(">", "＞");
const line = cells => "| " + cells.map(clean).join(" | ") + " |";
const head = labels => [line(labels), line(labels.map(() => "---"))];
const name = r => [r.device, r.center, r.label, r.phase].map(clean).join(" · ");
const rate = (n, total) => total ? (n * 100 / total).toFixed(2) + "%" : "—";
const measurement = r => r.phase.startsWith("弹窗") ? r.ready : r.data;

function flags(row) {
  const items = [...row.errors];
  if (row.skeletons > 1) items.push("加载提示重复");
  if (row.phase === "回访" && row.segments?.some(s => s.type === "skeleton")) items.push("回访重现骨架");
  if (!valid(row.blankFrames) || !valid(row.blankMs)) items.push("空白缺测");
  else if (row.blankFrames > policy.maxBlankFrames || row.blankMs > 0) {
    items.push(row.blankMs >= policy.blankMs ? "持续空白" : "短暂空白");
  }
  if (row.cls > policy.cls) items.push("布局偏移");
  if (row.overflow) items.push("横向溢出");
  if (row.duplicates) items.push("同参 GET 重复");
  if (row.phase !== "冷启动" && !valid(row.shell)) items.push("未见主体");
  if (row.requests.some(q => q.failed || q.status !== 200)) items.push("接口异常");
  return items;
}

function sample(row, metric, value, errors, id) {
  const result = metric ? evaluate(metric, row.device, value) : {};
  const failed = !valid(value) || !metric || errors.length > 0;
  const grade = !valid(value) || !metric ? "缺测" : failed ? "失败" : result.grade;
  return { id, round: row.round, device: row.device, metric, value, limit: result.limit, grade,
    excess: failed ? null : result.excess, failed, warnings: [...errors] };
}

// 同轮重复访问、同路径的不同请求分别编号，不能合并为多个统计样本。
export function analyze(rows) {
  const pages = [], requests = [], occurrences = new Map();
  function next(round, id) {
    const key = round + "/" + id;
    const n = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, n);
    return n === 1 ? id : id + " #" + n;
  }
  for (const r of rows) {
    const id = next(r.round, name(r));
    const notices = flags(r);
    const page = sample(r, policy.phases[r.phase], measurement(r),
      notices.filter(x => !["布局偏移", "横向溢出"].includes(x)), id);
    page.warnings = notices;
    page.row = r;
    pages.push(page);
    for (const q of r.requests) {
      const path = q.path.split("?")[0] + (q.variant ? " 组" + q.variant : "") + (q.poll ? "（轮询）" : "");
      const api = sample(r, "api", q.serverMs, q.failed || q.status !== 200 ? ["接口异常"] : [],
        next(r.round, id + " · " + path));
      api.warnings.push(...sqlWarnings(q));
      api.request = q;
      requests.push(api);
    }
  }
  return { pages, requests };
}

function totals(samples, type, device) {
  const rows = samples.filter(s => s.device === device);
  const counts = ["优秀", "建议", "及格", "不及格"].map(g => rows.filter(r => r.grade === g).length);
  const failed = rows.filter(s => s.failed).length;
  return line([device, type, rows.length, ...counts, failed, rate(counts[0]+counts[1], rows.length),
    stats(rows.filter(r => !r.failed).map(r => r.value)).max]);
}

const problem = s => s.failed || s.excess > 0 || s.warnings.length;
const description = s => {
  const q = s.request;
  const notes = [s.grade, ...s.warnings];
  if (q?.checkoutMs > policy.sql.checkoutMs && valid(q.openMs) && valid(q.pingMs)) {
    const other = Math.max(0, q.checkoutMs - q.openMs - q.pingMs);
    notes.push(`同次获取连接中建连 ${q.openMs} ms、探活 ${q.pingMs} ms、其他 ${other.toFixed(2)} ms`);
  }
  if (q?.slowestMs > policy.sql.slowestMs && q.slowestIndex && valid(q.slowestGcMs)) {
    notes.push("第 " + q.slowestIndex + " 条 SQL 与全代回收重叠 " + q.slowestGcMs + " ms");
  }
  return notes.join("、");
};
const fields = s => [s.value, s.limit, s.excess, description(s)];

function dailyReport(data, prior, experience) {
  const { pages, requests } = data;
  const all = [...pages, ...requests];
  const warnings = all.filter(problem);
  const lines = ["## 分端结果", "", "单位为毫秒。达标率按优秀与建议合计除以全部观察数计算。接口按每次 GET 独立计数，SQL 预算单列警告。",
    "", ...head(["端","类型","次数","优秀","建议","及格","不及格","失败或缺测","耗时达标率","最大值"])];
  for (const device of ["PC", "H5"]) lines.push(totals(pages,"页面与弹窗",device), totals(requests,"接口",device));
  for (const { row } of pages) {
    if (!row.startupPaths) continue;
    const windows = row.startupPaths.map(path => {
      const first = row.requests.findIndex(q => q.path === path);
      const window = first < 0 ? "未覆盖" : first < row.standardWindowCount ? "标准" : "延长观察";
      return path + "（" + window + "）";
    });
    lines.push("", row.device + " 冷启动条件请求首次出现 · " + windows.join("、"));
  }
  lines.push("", "## 本轮异常与警告", "");
  for (const check of experience.filter(problem)) {
    warnings.push({ ...check, grade: check.failed ? "失败" : "警告" });
  }
  if (!warnings.length) lines.push("已采样入口未发现异常或预算超标。");
  else lines.push(...head(["场景或请求","实测","目标","超出","等级与复核项"]), ...warnings.map(s => line([s.id, ...fields(s)])));
  const previous = new Map([...(prior?.pages ?? [])].map(s => [s.id,s.failed ? null : s.value]));
  if (prior) {
    lines.push("", "## 同条件对照", "", "仅对照页面操作。接口参数已脱敏，跨运行需另核参数。", "", ...head(["场景或请求","前","后","变化"]));
    for (const s of pages) {
      const before = previous.get(s.id);
      lines.push(line([s.id, before, s.value, valid(before) && !s.failed ? +(s.value-before).toFixed(2) : "—"]));
      previous.delete(s.id);
    }
    for (const [id, before] of previous) lines.push(line([id,before,"未覆盖","—"]));
  }
  lines.push("", "## 本轮明细", "", "<details><summary>页面与弹窗 · " + pages.length + " 次观察</summary>", "",
    ...head(["端 · 中心 · 入口 · 阶段","指标","实测","目标","超出","等级与复核项","主体","数据","控件","GET","SQL","加载段","空白帧","最长空白 ms","CLS","含输入偏移"]));
  for (const s of pages) {
    const r = s.row;
    lines.push(line([s.id, s.metric, ...fields(s), r.shell, r.data, r.ready, r.requests.length,
      r.requests.every(q => valid(q.sql)) ? r.requests.reduce((n,q) => n+q.sql,0) : null,
      r.skeletons, r.blankFrames, r.blankMs, r.cls?.toFixed(3), r.shift?.toFixed(3)]));
  }
  lines.push("", "</details>", "", "<details><summary>接口与 SQL · " + requests.length + " 次请求</summary>", "",
    ...head(["场景 · 路径","实测","目标","超出","等级与复核项","SQL 条数","累计 SQL","最慢 SQL","获取连接","最慢 SQL 序号","该 SQL 全代回收重叠","请求全代回收重叠"]));
  for (const s of requests) {
    const q = s.request;
    lines.push(line([s.id,...fields(s),q.sql,q.dbMs,q.slowestMs,q.checkoutMs,q.slowestIndex,q.slowestGcMs,q.gcMs]));
  }
  return [...lines,"","</details>"];
}

function formalReport(data, prior, rounds) {
  function grouped(set) {
    const groups = new Map();
    for (const s of [...set.pages, ...set.requests]) {
      if (!groups.has(s.id)) groups.set(s.id, []);
      groups.get(s.id).push(s);
    }
    return groups;
  }
  const lines = ["## 同场景多轮统计", "", "按端、入口、阶段与同轮出现次序分组。请求参数按本次运行的匿名组分开，跨版本不匹配匿名组。缺轮单列，失败不计入耗时。分位数样本不足时不判级。",
    "", ...head(["场景","尝试","成功","失败","失败率","缺轮","最大","中位数","P50","P95","P99","目标","等级","基线中位数","基线 P95","复核"])];
  const groups = grouped(data), old = prior ? grouped(prior) : new Map();
  const summarize = samples => stats(samples.map(s => s.failed ? null : s.value));
  for (const [id, samples] of groups) {
    const s = samples[0], result = summarize(samples), before = summarize(s.request ? [] : old.get(id) ?? []);
    const issues = new Set(samples.flatMap(r => r.warnings));
    if (result.p95 != null && before.p95 != null && result.p95 > before.p95*1.1 && result.p95 > before.p95+20) issues.add("P95 回退待复核");
    lines.push(line([id,samples.length,result.n,result.failed,rate(result.failed,samples.length),
      rounds-samples.length,result.max,result.median,...[result.p50,result.p95,result.p99].map(x => x ?? "样本不足"),
      s.limit,result.p95 != null && s.metric && !result.failed && samples.length === rounds ? evaluate(s.metric,s.device,result.p95).grade : "未判级",
      before.median,before.p95,[...issues].join("、")]));
  }
  for (const id of old.keys()) if (!groups.has(id)) lines.push(line([id,"本轮未覆盖"]));
  return lines;
}

function experienceReport(rows, config, samples, checks) {
  if (config.version !== 4) return [];
  const lines = ["## 浏览器体验", "",
    "LCP 取冷启动，INP 取交互巡检。CLS 为截至各阶段结束的文档值，不相加。长任务分阶段去重，仅统计超过 " + policy.longTaskMs + " ms 的主线程任务。", "",
    ...head(["轮","端","阶段","INP ms","LCP ms","CLS","长任务数","最长 ms","累计 ms","脚本异常数","复核项"])];
  for (const check of checks) {
    const { device, round, phase } = check;
    const s = samples.find(x => x.device === device && x.round === round && x.phase === phase);
    const tasks = phaseTasks(s, samples);
    const cold = phase === "冷启动";
    lines.push(line([round, device, phase, cold ? "不适用" : s?.INP ?? (s?.interactions === 0 ? "无交互" : "—"),
      cold ? s?.LCP : "不适用", s?.CLS?.toFixed(3), tasks?.length,
      tasks?.reduce((max,t) => Math.max(max,t.duration), 0), tasks?.reduce((sum,t) => sum+t.duration, 0),
      s?.errors, check.warnings.join("、") || "—"]));
  }
  const details = samples.flatMap(s => (phaseTasks(s, samples) ?? []).map(task =>
    line([s.round, s.device, s.phase, task.startTime.toFixed(1), task.duration, taskWindow(s, task)])));
  if (details.length) lines.push("", "长任务与操作的时间重叠仅供定位，不能据此判定成因。", "",
    "| 轮次 | 设备 | 阶段 | 文档起点后 ms | 时长 ms | 重叠操作 |", "|---|---|---|---|---|---|", ...details);
  lines.push("", "JS 堆以 MiB 计，取交互文档起点及各中心结束时的已用量。采样峰值不代表进程峰值，净变化不能单独证明泄漏。错误率分别按受脚本异常影响的操作和失败 GET 计算，括号内为分子与分母。", "",
    ...head(["轮","端","JS 堆起点","终点","采样峰值","净变化","前端操作错误率","接口错误率"]));
  const mib = bytes => (bytes / 1048576).toFixed(2);
  const ratio = (n,total) => total ? rate(n,total) + " (" + n + "/" + total + ")" : "—";
  for (const s of samples.filter(x => x.phase === "巡检")) {
    const group = rows.filter(r => r.device === s.device && r.round === s.round);
    const requests = group.flatMap(r => r.requests);
    const heap = s.heap?.map(h => h.bytes);
    const memory = heap?.length === config.targets.length + 1 && heap.every(valid)
      ? [heap[0], heap.at(-1), Math.max(...heap), heap.at(-1) - heap[0]].map(mib) : Array(4).fill(null);
    lines.push(line([s.round, s.device, ...memory,
      ratio(group.filter(r => r.errors.includes("脚本异常")).length, group.length),
      ratio(requests.filter(q => q.failed || q.status !== 200).length, requests.length)]));
  }
  return [...lines, ""];
}

export function report(rows, baseline, config, samples = []) {
  const data = analyze(rows), prior = baseline && analyze(baseline);
  const checks = config.version === 4 ? experienceChecks(samples, config) : [];
  return ["# ERP 双端性能巡检", "",
    (config.isolated ? "万单隔离库 · " + (config.serial ? "串行" : "并行") : "本机只读开发库") + " · Chromium PC " + (config.version === 1 ? 1440 : 1366) + "×844 / H5 390×844 模拟 · 附加延迟 " + config.lag + " ms · " + config.rounds + " 轮",
    "", "业务标记、保留内容和可编辑控件分别计时。未覆盖真机、其他角色、写入及专项交互，预览不能证明最新数据就绪。", "",
    ...experienceReport(rows, config, samples, checks),
    ...(config.rounds === 1 ? dailyReport(data,prior,checks) : formalReport(data,prior,config.rounds)), ""].join("\n");
}
