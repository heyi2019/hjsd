// 每条记录对应一个实际渲染的视口或状态。没有命中与没有违规分开统计。
export function summarizeCoverage(rows, required = []) {
  const measured = {}, counts = {};
  // 同端、同入口、同交互状态在不同主题与宽度间互相核对，避免整组消失时仍通过。
  const families = new Map();
  for (const row of rows) {
    if (row.family && !families.has(row.family)) families.set(row.family, new Set());
    for (const [key, n] of Object.entries(row.coverage ?? {})) {
      measured[key] = (measured[key] ?? 0) + n;
      if (n > 0 && row.family) families.get(row.family).add(key);
    }
    for (const [key, n] of Object.entries(row.counts ?? {})) counts[key] = (counts[key] ?? 0) + n;
  }
  const missing = required.filter(key => !(measured[key] > 0));
  for (const row of rows) {
    for (const key of new Set([...(row.required ?? []), ...(families.get(row.family) ?? [])])) {
      if (!(row.coverage?.[key] > 0)) missing.push([row.width, row.key, row.state, key].filter(Boolean).join("/"));
    }
  }
  const unobserved = Object.keys(measured).filter(key => measured[key] === 0 && !required.includes(key));
  return { samples: rows.length, counts, measured, missing, unobserved };
}

export function navigationTargets(mobile) {
  return ["card", "section", "stat", "filter", "search", "searchText",
    ...(mobile ? ["toggle", "primary", "illustratedStat"] : ["select", "export"])];
}

// 可确定的失败和依赖真实落字位置的复核项分别统计。
export function accessibilityFailures(contrast, a11y) {
  return [
    ...contrast.fails.map(item => ({ rule: "contrast", ...item })),
    ...a11y.missingName.map(element => ({ rule: "missing-name", element })),
    ...a11y.hiddenFocusable.map(element => ({ rule: "hidden-focusable", element })),
    ...a11y.keyboardUnreachable.map(element => ({ rule: "keyboard-unreachable", element })),
    ...a11y.tinyTargets.map(item => ({ rule: "target-spacing", ...item })),
    ...(a11y.imgNoAlt ? [{ rule: "missing-alt", count: a11y.imgNoAlt }] : []),
  ];
}
