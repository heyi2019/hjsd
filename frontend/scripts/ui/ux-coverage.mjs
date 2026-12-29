// 每条记录对应一个实际渲染的视口或状态。没有命中与没有违规分开统计。
export function summarizeCoverage(rows, required = []) {
  const measured = {}, counts = {};
  for (const row of rows) {
    for (const [key, n] of Object.entries(row.coverage ?? {})) measured[key] = (measured[key] ?? 0) + n;
    for (const [key, n] of Object.entries(row.counts ?? {})) counts[key] = (counts[key] ?? 0) + n;
  }
  const missing = required.filter(key => !(measured[key] > 0));
  for (const row of rows) {
    for (const key of row.required ?? []) {
      if (!(row.coverage?.[key] > 0)) missing.push([row.width, row.key, row.state, key].filter(Boolean).join("/"));
    }
  }
  const unobserved = Object.keys(measured).filter(key => measured[key] === 0 && !required.includes(key));
  return { samples: rows.length, counts, measured, missing, unobserved };
}

export function navigationTargets(mobile) {
  return ["card", "section", "stat", "filter", "search", "searchText",
    ...(mobile ? ["toggle", "primary"] : ["select", "export"])];
}
