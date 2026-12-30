function group(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

const clean = value => String(value).replace(/[|\r\n<>]/g, " ");
const pageKey = row => [row.device, row.center, row.label, row.phase].map(clean).join(" · ");
const numbers = values => values.filter(Number.isFinite).sort((a, b) => a - b);
const percentile = values => values[Math.ceil(values.length * .95) - 1];
function summary(rows, key) {
  const values = numbers(rows.map(r => r[key]));
  const n = values.length;
  if (!n) return "—";
  const median = (values[Math.floor(n / 2)] + values[Math.floor((n - 1) / 2)]) / 2;
  const count = n < rows.length ? ` (${n}/${rows.length})` : "";
  return `${Math.round(median)} / ${Math.round(percentile(values))}${count}`;
}

function metrics(now, before, keys) {
  return keys.map(k => [before && summary(before, k), summary(now, k)].filter(Boolean).join(" → ")).join(" | ");
}

function warnings(row) {
  const flags = [...row.errors];
  if (row.skeletons > 1) flags.push("加载提示重复");
  if (row.phase === "回访" && row.segments?.some(s => s.type === "skeleton")) flags.push("回访重现骨架");
  if (row.blankMs >= 100) flags.push("疑似空白");
  if (row.cls > .1) flags.push("布局偏移");
  if (row.overflow) flags.push("横向溢出");
  if (row.duplicates) flags.push("同参 GET 重复");
  if (row.requests.some(q => q.status !== 200 || q.failed)) flags.push("接口异常");
  if (row.requests.some(q => !Number.isFinite(q.sql))) flags.push("SQL 未采集");
  if (row.phase === "冷启动") {
    if (row.data > (row.device === "PC" ? 800 : 1200)) flags.push("超目标");
    return flags;
  }
  if (row.shell == null) flags.push("未见主体");
  const modal = row.phase.startsWith("弹窗");
  const time = modal ? row.ready : row.data;
  if (time == null) flags.push("缺测");
  else if (time > (modal ? 300 : row.phase === "回访" ? 200 : 500)) flags.push("超目标");
  return flags;
}

export function report(rows, baseline, config) {
  const pages = group(rows, pageKey), old = group(baseline ?? [], pageKey);
  const lines = ["# ERP 双端性能巡检", "",
    `本机开发库 · Chromium PC ${config.version === 2 ? 1366 : 1440}×844 / H5 390×844 触屏模拟 · 额外延迟 ${config.lag}ms · ${rows.length} 次观察`,
    "", "数字按中位数 / P95 展示，时间单位为毫秒。箭头由基线指向本轮。括号为有效样本数 / 总数，— 表示没有采到。10 轮用于前后对照。正式 P95 判定须在规定条件下取得至少 30 个有效样本。",
    "", "## 页面与弹窗", "",
    "疑点按观察窗口统计。主体、数据和控件以 DOM 标志估算。布局偏移只在本次操作窗口累计。灰屏、缓存旧值及按钮真实交互需复查。",
    "", "| 设备 · 板块 · 入口 · 场景 | 样本 | 主体 | 数据 | 控件 | GET | SQL | 加载段峰值 | 最长空白 ms | CLS / 含输入偏移峰值 | 复核项 |",
    "|---|---:|---|---|---|---|---|---:|---:|---|---|"];
  function enrich(batch) {
    return batch?.map(r => ({ ...r, gets: r.requests.length,
      sql: r.requests.reduce((n, q) => n + q.sql, 0) }));
  }
  for (const [id, batch] of [...pages].sort()) {
    const flags = new Set(batch.flatMap(warnings));
    if (baseline && !old.has(id)) flags.add("无基线");
    const key = batch[0].phase.startsWith("弹窗") ? "ready" : "data";
    const now = percentile(numbers(batch.map(r => r[key])));
    const prior = percentile(numbers((old.get(id) ?? []).map(r => r[key])));
    if (now > prior * 1.1 && now > prior + 20) flags.add("P95 回退待复测");
    const peak = k => batch[0].phase === "冷启动" ? "—" : Math.max(...batch.map(r => r[k] ?? 0));
    const decimal = k => batch[0].phase === "冷启动" ? "—" : peak(k).toFixed(3);
    const values = metrics(enrich(batch), enrich(old.get(id)), ["shell", "data", "ready", "gets", "sql"]);
    lines.push(`| ${id} | ${batch.length} | ${values} | ${peak("skeletons")} | ${peak("blankMs")} | ${decimal("cls")} / ${decimal("shift")} | ${[...flags].join("、")} |`);
  }
  for (const id of old.keys()) if (!pages.has(id)) lines.push(`| ${id} | 本轮未覆盖 |`);
  const endpoints = data => group(data.flatMap(r => r.requests.map(q => ({ ...q, device: r.device }))),
    q => clean(q.device + " " + q.path));
  const previous = endpoints(baseline ?? []);
  lines.push("", "## 接口", "", "同一路径合并不同参数，按单次请求统计。SQL 时间为游标执行总时长。服务端 P95 超过 200ms 标记复核。",
    "", "| 设备与路径 | 次数 | 服务端 | SQL 条数 | SQL 时间 | 复核项 |", "|---|---:|---|---|---|---|");
  for (const [id, batch] of [...endpoints(rows)].sort()) {
    const flags = [];
    if (percentile(numbers(batch.map(q => q.serverMs))) > 200) flags.push("P95");
    if (batch.some(q => q.status !== 200)) flags.push("响应异常");
    lines.push(`| ${id} | ${batch.length} | ${metrics(batch, previous.get(id), ["serverMs", "sql", "dbMs"])} | ${flags.join("、")} |`);
  }
  return lines.join("\n") + "\n";
}
