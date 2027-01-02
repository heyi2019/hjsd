import { experienceChecks } from "./experience.mjs";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { policy } from "./metrics.mjs";
import { centers, gaps } from "./coverage.mjs";
import { analyze, report } from "./report.mjs";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const attachment = resolve(repo, "docs/性能规范附件-性能报告.md");
const manual = "\n## 待优化\n";

export function mergeReport(source, text, full) {
  const begin = "<!-- performance:" + (full ? "full" : "partial") + " -->";
  const end = begin.replace("performance:", "/performance:");
  const block = begin + "\n" + text.trim() + "\n" + end;
  const start = source.indexOf(begin), finish = source.indexOf(end);
  if (source.lastIndexOf(begin) !== start || source.lastIndexOf(end) !== finish) throw Error("报告边界重复");
  if (start >= 0 && finish > start) return source.slice(0,start) + block + source.slice(finish+end.length);
  if (start >= 0 || finish >= 0 || !source.includes(manual)) throw Error("性能报告边界异常，保留原文件");
  return source.replace(manual, () => "\n" + block + "\n" + manual);
}

// 仅处理本次实际采到的指标。局部巡检不得移除其他入口的警告。
export function updateWarnings(source, gate, sampledAt, path) {
  if (!gate?.observed) return source;
  const start = "<!-- performance:active -->", end = "<!-- /performance:active -->";
  const left = source.indexOf(start), right = source.indexOf(end);
  if ((left < 0) !== (right < 0) || (left >= 0 && right <= left) || !source.includes(manual))
    throw Error("当前警告区边界异常");
  const entries = new Map();
  if (left >= 0) {
    for (const line of source.slice(left, right).split("\n")) {
      if (!line.startsWith("- ")) continue;
      const name = line.split(" ｜ ")[0].slice(2);
      entries.set(name,line);
    }
  }
  const resolved = [];
  for (const name of gate.observed) {
    const change = gate.changes[name];
    if (change && change.after > change.limit) {
      entries.set(name, "- " + name + " ｜ " + change.state + " ｜ " +
        (change.before ?? "—") + " → " + change.after + "，目标 ≤ " + change.limit + " ｜ " + sampledAt);
    } else if (entries.delete(name)) resolved.push(name);
  }
  const lines = [start, "### 开发门禁当前警告", "", ...entries.values()];
  if (!entries.size) lines.push("暂无未关闭的采样警告。");
  const archive = left < 0 ? [] : source.slice(left,right).split("\n").filter(line=>line.startsWith("* "));
  lines.push("", "#### 同项复测达标记录", "", ...archive,
    ...resolved.map(name=>"* " + sampledAt + " ｜ " + name + " ｜ " + path), end);
  const block = lines.join("\n");
  return left < 0 ? source.replace(manual, () => manual + "\n" + block + "\n")
    : source.slice(0,left) + block + source.slice(right + end.length);
}

export async function publish(out, file = attachment) {
  const { config, rows, samples = [], sampledAt, candidate } = JSON.parse(await readFile(resolve(out,"audit.json"),"utf8"));
  if (config.rounds !== 1 || config.lag || config.version !== 4) return;
  if (!config.targets.length || !Number.isFinite(Date.parse(sampledAt)) || JSON.stringify(config.policy) !== JSON.stringify(policy))
    throw Error("范围、采样时间或阈值不匹配，保留原附件");
  if (rows.some(r => r.round !== 1 || !["PC","H5"].includes(r.device) ||
      !config.targets.some(id => centers[id][0] === r.center))) throw Error("样本与申报范围不符");
  const missing = gaps(rows,config);
  const { pages, requests } = analyze(rows);
  if (experienceChecks(samples, config).some(r => r.failed) || missing.length || pages.some(r => r.failed) || requests.some(r => r.failed)) {
    throw Error("巡检失败或缺测，保留上次有效附件 " + missing.join("、"));
  }
  const full = !Object.keys(config.pages ?? {}).length && Object.keys(centers).every(id => config.targets.includes(id));
  const scope = config.targets.map(id => centers[id][0] + (config.pages?.[id] ? "（" + config.pages[id].join("、") + "）" : "")).join("、");
  const path = relative(repo,resolve(out,"audit.json"));
  const evidence = path.startsWith("outputs/performance/") ? path : "自定义目录的 audit.json";
  let gate;
  let identity = candidate ?? "工作区";
  if (path.startsWith("outputs/performance/gate-") && path.endsWith("/after/audit.json")) {
    gate = JSON.parse(await readFile(resolve(out,"../gate.json"),"utf8"));
    identity = "基线 " + gate.base.slice(0,9) + " · 候选 " + gate.candidate.slice(0,12);
  }
  const heading = "## " + (full ? "全站单轮巡检" : "最近一次局部巡检") + "\n\n" + sampledAt + " · " + scope +
    " · " + identity + " · `" + evidence + "`\n\n";
  const optional = ["PC","H5"].map(device => {
    const observed = rows.filter(r => r.device === device && r.center === "工作台" && r.label.startsWith("待办"));
    return device + " " + (observed.length ? observed.map(r => r.phase).join("、") : "未覆盖，不计达标");
  });
  const todo = config.targets.includes("workbench") ? "条件场景 · 工作台待办 · " + optional.join(" · ") + "\n\n" : "";
  let body = report(rows,null,config,samples).split("\n").slice(2).join("\n");
  if (!full) body = body.replace(/^## /gm,"### 局部 · ");
  const source = await readFile(file,"utf8");
  const section = source.split(full ? "<!-- performance:full -->" : "<!-- performance:partial -->")[1];
  const last = section?.trim().split("\n")[2]?.split(" ")[0];
  if (Date.parse(last) > Date.parse(sampledAt)) throw Error("已有更新样本，保留原附件");
  const slow = [...pages,...requests].filter(r => r.excess > 0).length;
  const sql = requests.filter(r => r.warnings.length).length;
  const summary = "本轮耗时超标 " + slow + " 次，数据库诊断警告涉及 " + sql + " 次请求，两类可能重叠。\n\n";
  const decision = gate?.observed ? "新增严重退化阻断 " + gate.blocking.length +
    " 项，比较样本 " + (gate.reference ?? "暂无同条件记录") + "。\n\n" : "";
  const result = updateWarnings(mergeReport(source, heading + todo + summary + decision + body, full),
    gate, sampledAt, evidence);
  if (source === result) return;
  const temp = file + "." + process.pid + ".tmp";
  try {
    await writeFile(temp,result,{flag:"wx"});
    if (await readFile(file,"utf8") !== source) throw Error("附件已被其他任务更新，请复用原样本同步");
    await rename(temp,file);
  } finally { await unlink(temp).catch(() => {}); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error("请指定包含 audit.json 的报告目录");
  await publish(process.argv[2]);
}
