import { readFileSync } from "node:fs";
export const centers = JSON.parse(readFileSync(new URL("./scenes.json", import.meta.url), "utf8"));

function canonical(center, label) {
  if (center === "工作台") return label.replace(/消息$/, "");
  if (center === "客户" && label.startsWith("合作方（")) return "合作方";
  return label;
}

// 当前用户动态发现的新页签仍由 sweep 遍历。这里另查整个页签消失时无法动态发现的缺口。
export function gaps(rows, config) {
  const missing = [];
  for (const device of ["PC", "H5"]) for (const key of config.targets) {
    const [center,,defaults] = centers[key];
    const selected = config.pages?.[key];
    const expected = selected ?? defaults;
    for (let round = 1; round <= config.rounds; round++) {
      const batch = rows.filter(r => r.device === device && r.center === center && r.round === round);
      function requirePhase(label, phase) {
        if (!batch.some(r => canonical(center,r.label) === canonical(center,label) && r.phase === phase)) {
          missing.push([device,center,label,phase,round].join("/"));
        }
      }
      requirePhase(center, "进入");
      if (key === "workbench" && config.version !== 1) requirePhase("当期订单数", "冷启动");
      const initial = ["库存中心","客户档案","总览","经营概况","业务类型","资金效率","业绩排行榜","经营总览","最新"];
      if (device === "PC") initial.push("业务字典");
      for (const label of expected) {
        if (!initial.includes(canonical(center,label)) && !["划转","新增对账"].includes(label)) requirePhase(label,"首访");
        if (!["划转","新增对账"].includes(label)) requirePhase(label, "回访");
      }
      if (key === "funds") for (const label of ["划转","新增对账"]) {
        if (selected && !selected.includes(label)) continue;
        requirePhase(label,"弹窗首开");
        requirePhase(label,"弹窗重开");
      }
      if (key === "workbench" && batch.some(r => canonical(center,r.label) === "待办")) {
        requirePhase("待办","首访");
        requirePhase("待办","回访");
      }
      for (const row of batch) if (row.phase === "首访") requirePhase(row.label,"回访");
    }
  }
  return [...new Set(missing)];
}
