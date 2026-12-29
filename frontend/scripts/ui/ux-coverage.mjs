import { auditStates, auditViewports, standard } from "./standards.mjs";

// 专项最低要求独立于采样附件，合并时不能由采集端删减。
export function stateTargets(state, mobile) {
  const overlay = ["create","validation","drawer","template"].includes(state);
  return ["section", ...(overlay ? ["dialog"] : []),
    ...(state === "list" ? ["search","searchText","stat","filter",...(mobile ? ["toggle","primary"] : ["select","export"])] : []),
    ...(["create","validation"].includes(state) ? ["formControl","formLabel","formPair","formSubmit"] : []),
    ...(state === "validation" ? ["validation"] : []),
    ...(state === "template" ? ["field"] : []),
    ...(state === "expanded" ? ["toggle","filter","search","select","expanded"] : []),
    ...(state === "detail" ? ["primary","stat"] : [])];
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);

// 保留原始缺项，重复汇总不能把修复后的安全默认值当成实测证据。
function prepareBoundary(view, strict = false) {
  if (!record(view.boundaries)) view.boundaries = {};
  const b = view.boundaries;
  const gaps = new Set(list(b.evidenceGaps));
  for (const key of ["counts","coverage"]) {
    if (!record(b[key])) { gaps.add(key); b[key] = {}; }
    for (const [name,n] of Object.entries(b[key])) if (!count(n)) {
      gaps.add(key+"."+name);
      delete b[key][name];
    }
  }
  for (const key of ["required","violations"]) {
    const valid = list(b[key]).filter(item => typeof (key === "required" ? item : item?.rule) === "string");
    if (valid.length !== b[key]?.length || !Array.isArray(b[key])) gaps.add(key);
    b[key] = valid;
  }
  if (strict || b.inventory !== undefined || b.instanceIds !== undefined) {
    if (!record(b.inventory)) { gaps.add("inventory"); b.inventory = {}; }
    validateInventory(b,gaps,strict || Object.hasOwn(b.inventory,"interaction"));
  }
  b.evidenceGaps = [...gaps];
  return b;
}

function validateInventory({width,inventory,instanceIds},gaps,strict) {
  const side = Number(width <= standard.viewport.narrow);
  const groups = {
    component:["formControl","formLabel","formPair",...standard.controls.filter(item=>item.font?.[side] !== null).map(item=>item.key)],
    layout:standard.layouts.map(([,key])=>key),
    interaction:["expanded","validation","drawerLoop"],
  };
  for (const group of Object.keys(inventory)) if (!Object.hasOwn(groups,group)) {
    gaps.add("inventory."+group);
    delete inventory[group];
  }
  for (const [group,keys] of Object.entries(groups)) {
    if (!strict && !Object.hasOwn(inventory,group)) continue;
    if (!record(inventory[group])) { gaps.add("inventory."+group); inventory[group] = {}; }
    const entries = inventory[group];
    for (const key of new Set([...Object.keys(entries),...(strict ? keys : [])])) {
      const ids = instanceIds?.[key];
      const size = new Set(list(ids).filter(positive)).size;
      if (!count(entries[key])) { gaps.add("inventory."+key); entries[key] = 0; }
      if (!Array.isArray(ids) || size !== ids.length || size !== entries[key]) gaps.add("instances."+key);
      entries[key] = Math.max(entries[key],size);
    }
  }
}

function inventoryKeys(row) {
  return Object.values(row.inventory ?? {}).flatMap(group =>
    Object.keys(group).filter(key => group[key] > 0));
}

export function coverageRequirements(rows) {
  const families = new Map();
  for (const row of rows) {
    if (!row.family) continue;
    if (!families.has(row.family)) families.set(row.family, new Set());
    const keys = families.get(row.family);
    for (const key of row.required ?? []) keys.add(key);
    for (const [key,n] of Object.entries(row.coverage ?? {})) if (n > 0) keys.add(key);
    for (const key of inventoryKeys(row)) keys.add(key);
  }
  return rows.map(row => [...new Set([...(families.get(row.family) ?? row.required ?? []),...inventoryKeys(row)])]);
}

function missingInstance(row,key) {
  const minimum = Math.max(1,...Object.values(row.inventory ?? {}).map(group=>group[key] ?? 0));
  return !(Number.isSafeInteger(row.coverage?.[key]) && row.coverage[key] >= minimum);
}

function inventorySummary(rows) {
  const result = {component:{},layout:{},interaction:{}};
  for (const row of rows) for (const [group,summary] of Object.entries(result)) {
    for (const [key,expected] of Object.entries(row.inventory?.[group] ?? {})) {
      const item = summary[key] ??= {expected:0,measured:0,missing:0};
      const measured = Math.min(expected,row.coverage?.[key] ?? 0);
      item.expected += expected;
      item.measured += measured;
      item.missing += expected-measured;
    }
  }
  return result;
}

export function summarizeCoverage(rows, required = []) {
  const measured = {}, counts = {};
  const bySample = coverageRequirements(rows);
  const mandatory = new Set([...required,...bySample.flat()]);
  for (const row of rows) {
    for (const [key,n] of Object.entries(row.coverage ?? {})) measured[key] = (measured[key] ?? 0) + n;
    for (const [key,n] of Object.entries(row.counts ?? {})) counts[key] = (counts[key] ?? 0) + n;
  }
  const missing = required.filter(key => !(measured[key] > 0));
  rows.forEach((row,i) => {
    for (const key of bySample[i]) {
      if (missingInstance(row,key)) missing.push([row.width, row.key, row.state, key].filter(Boolean).join("/"));
    }
  });
  const unobserved = Object.keys(measured).filter(key => measured[key] === 0 && !mandatory.has(key));
  return { samples: rows.length, counts, measured, missing, unobserved };
}

export function navigationTargets(mobile) {
  return ["card", "section", "stat", "filter", "search", "searchText",
    ...(mobile ? ["toggle", "primary", "illustratedStat"] : ["select", "export", "desktopStat"])];
}

const detailKeys = ["headings","tiny","missingName","hiddenFocusable","keyboardUnreachable","tinyTargets","spacedTargets"];
const positive = n => Number.isSafeInteger(n) && n > 0;
const list = value => Array.isArray(value) ? value : [];

// 缺失明细不等于检查结果为空。先记录缺项，再安全读取仍可用于定位的违规明细。
function missingEvidence({boundaries,focus,contrast,a11y}) {
  const missing = [...boundaries.evidenceGaps];
  const pixels = contrast?.pixels;
  if (!count(pixels?.checked) || !count(pixels.failed) || !count(pixels.revealed) ||
      pixels.failed > pixels.checked || pixels.revealed > pixels.checked) missing.push("contrast.pixels");
  if (!count(a11y?.images) || !count(a11y.imgNoAlt) || a11y.imgNoAlt > a11y.images) missing.push("missing-alt");
  const desktop = boundaries.width === auditViewports[0].w && boundaries.viewportName === auditViewports[0].name;
  if (!positive(boundaries.counts.actions)) missing.push("actions");
  if ((desktop || focus) && (!positive(focus?.sampled) || !Number.isSafeInteger(focus.failed) ||
      focus.failed < 0 || focus.failed > focus.sampled)) missing.push("focus");
  if (!positive(contrast?.scanned) || !Array.isArray(contrast.fails) || !Array.isArray(contrast.review)) missing.push("contrast");
  if (!positive(a11y?.controls) || !positive(a11y?.textCount) ||
      detailKeys.some(key=>!Array.isArray(a11y[key]))) missing.push("a11y");
  if (!positive(boundaries.counts.viewport) || !positive(boundaries.counts.containers)) missing.push("geometry");
  return missing;
}

// 可确定的失败和依赖真实落字位置的复核项分别统计。
export function accessibilityFailures(contrast, a11y) {
  return [
    ...list(a11y?.headings),
    ...list(a11y?.tiny).map(item => ({rule:"tiny-text", ...item})),
    ...list(contrast?.fails).map(item => ({ rule: "contrast", ...item })),
    ...list(a11y?.missingName).map(element => ({ rule: "missing-name", element })),
    ...list(a11y?.hiddenFocusable).map(element => ({ rule: "hidden-focusable", element })),
    ...list(a11y?.keyboardUnreachable).map(element => ({ rule: "keyboard-unreachable", element })),
    ...list(a11y?.tinyTargets).map(item => ({ rule: "target-spacing", ...item })),
    ...(positive(a11y?.imgNoAlt) && a11y.imgNoAlt <= a11y.images ? [{ rule: "missing-alt", count: a11y.imgNoAlt }] : []),
  ];
}

// 每个规则独立统计命中、失败、复核和未命中的视口数。同一视口可同时有失败和待复核文字。
export function ruleCoverage(views) {
  const summary = {};
  function add(key, measured, failed = 0, review = 0, missing = false) {
    const row = summary[key] ??= {measured:0, failed:0, review:0, unobserved:0, missing:0};
    if (measured) row.measured++;
    else row.unobserved++;
    if (missing) row.missing++;
    if (failed) row.failed++;
    if (review) row.review++;
  }
  for (const view of views) {
    prepareBoundary(view);
    const {contrast,boundaries,a11y,focus} = view;
    const missing = missingEvidence(view);
    for (const key of ["a11y","geometry"]) add(key,!missing.includes(key),false,0,missing.includes(key));
    add("evidence",!boundaries.evidenceGaps.length,false,0,!!boundaries.evidenceGaps.length);
    const failures = new Set(boundaries.violations.map(v => v.rule));
    for (const key of new Set([...Object.keys(boundaries.coverage), ...boundaries.required])) {
      const count = boundaries.coverage[key];
      add(key,count,false,0,boundaries.required.includes(key) && missingInstance(boundaries,key));
    }
    for (const [rule,key] of Object.entries({
      "field-distance":"formPair", "field-label":"formControl", "stat-columns":"statColumns",
      "stat-last":"statLast", "stat-value":"statValue", "stat-order":"statOrder", "text-clipped":"titleText",
      "viewport-overflow":"viewport", "container-overflow":"containers", "stack-spacing":"pairs",
      "stack-overlap":"pairs", "layout-spacing":"pairs", "overlay-bounds":"overlays", "overlay-clipped":"overlays",
      "image-text-overlap":"images", "render-font":"fonts", "render-gap":"gaps", "render-height":"heights",
      "render-width":"widths", "render-radius":"radii", "render-padding":"padding", "missing-control":"instances",
    })) add(rule,boundaries.coverage[key] ?? boundaries.counts[key],failures.has(rule));
    add("actions",boundaries.counts.actions,[...failures].some(id=>id.startsWith("action-")),0,missing.includes("actions"));
    add("focus",focus?.sampled,focus?.failed,0,missing.includes("focus"));
    add("contrast",contrast?.scanned,list(contrast?.fails).length,list(contrast?.review).length,missing.includes("contrast"));
    add("contrast.pixels",contrast?.pixels?.checked,!missing.includes("contrast.pixels") && contrast?.pixels?.failed,0,missing.includes("contrast.pixels"));
    add("heading",a11y?.headingCount,list(a11y?.headings).length);
    add("tiny-text",a11y?.textCount,list(a11y?.tiny).length);
    add("missing-name",a11y?.controls,list(a11y?.missingName).length);
    add("missing-alt",a11y?.images,!missing.includes("missing-alt") && a11y?.imgNoAlt,0,missing.includes("missing-alt"));
    add("target-spacing",list(a11y?.tinyTargets).length+list(a11y?.spacedTargets).length,list(a11y?.tinyTargets).length);
    add("keyboard-unreachable",a11y?.controls,list(a11y?.keyboardUnreachable).length);
    add("hidden-focusable",a11y?.controls,list(a11y?.hiddenFocusable).length);
  }
  return summary;
}

// 默认页与专项状态共用判定。未执行的键盘或无障碍测量单列未命中。
export function summarizeViews(views) {
  const rows = views.map(v => prepareBoundary(v));
  for (const {boundaries:b,a11y} of views) {
    if (b.inventory) b.coverage.drawerLoop = count(a11y?.focusLoops) ? a11y.focusLoops : 0;
  }
  const requirements = coverageRequirements(rows);
  const statusCounts = {"通过":0,"违规":0,"未覆盖":0,"需复核":0};
  views.forEach((view,i) => {
    const {boundaries,focus} = view;
    boundaries.required = requirements[i];
    view.missing = boundaries.required.filter(key => missingInstance(boundaries,key));
    if (["drawer","template"].includes(boundaries.state) && !view.a11y?.focusLoops &&
        !view.missing.includes("drawerLoop")) view.missing.push("drawerLoop");
    view.missing.push(...missingEvidence(view));
    view.accessibilityFailures = accessibilityFailures(view.contrast,view.a11y);
    const failed = boundaries.violations.length || view.accessibilityFailures?.length ||
      (!view.missing.includes("focus") && focus?.failed) ||
      (!view.missing.includes("contrast.pixels") && view.contrast.pixels.failed);
    view.status = failed ? "违规" : view.missing.length ? "未覆盖" :
      list(view.contrast?.review).length ? "需复核" : "通过";
    statusCounts[view.status]++;
  });
  return {statusCounts,inventory:inventorySummary(rows),ruleCoverage:ruleCoverage(views),crossViewport:summarizeCoverage(rows)};
}

// 专项状态由采集用例独立声明，每种主题必须恰好覆盖每个视口的每个状态。
export function stateViews(report,theme,build,required = auditStates) {
  for (const [width,states] of Object.entries(required)) {
    if (!Array.isArray(report?.expectedStates?.[width]) || states.some(state => !report.expectedStates?.[width]?.includes(state))) throw Error("专项声明缺项 " + width);
  }
  if (Object.keys(report.expectedStates ?? {}).some(width => !Object.hasOwn(required,width) ||
      report.expectedStates[width].length !== required[width].length)) throw Error("专项声明不匹配");
  if (!build || report.build !== build) throw Error("专项状态构建不匹配");
  const expected = Object.entries(report.expectedStates ?? {}).flatMap(([width,states]) => {
    if (!Array.isArray(states) || !states.length) throw Error("专项状态清单为空 " + width);
    return states.map(state => width + "/" + state);
  });
  const pending = new Set(expected);
  if (!pending.size || pending.size !== expected.length) throw Error("专项状态清单缺失或重复");
  if (!Array.isArray(report.views)) throw Error("专项状态缺测 " + theme);
  const views = report.views.filter(view => view?.theme === theme);
  for (const view of views) {
    const boundaries = prepareBoundary(view,required === auditStates);
    const {width,state} = boundaries;
    if (required === auditStates) {
      boundaries.required = [...new Set([...boundaries.required,...stateTargets(state,width <= standard.viewport.narrow)])];
    }
    if (!pending.delete(width + "/" + state)) throw Error("专项状态重复或未声明 " + [theme,width,state].join("/"));
  }
  if (pending.size) throw Error("专项状态缺测 " + theme + " " + [...pending].join(", "));
  return views;
}
