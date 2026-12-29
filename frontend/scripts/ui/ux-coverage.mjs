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
    ...(mobile ? ["toggle", "primary", "illustratedStat"] : ["select", "export", "desktopStat"])];
}

// 可确定的失败和依赖真实落字位置的复核项分别统计。
export function accessibilityFailures(contrast, a11y) {
  return [
    ...(a11y.headings ?? []),
    ...(a11y.tiny ?? []).map(item => ({rule:"tiny-text", ...item})),
    ...contrast.fails.map(item => ({ rule: "contrast", ...item })),
    ...a11y.missingName.map(element => ({ rule: "missing-name", element })),
    ...a11y.hiddenFocusable.map(element => ({ rule: "hidden-focusable", element })),
    ...a11y.keyboardUnreachable.map(element => ({ rule: "keyboard-unreachable", element })),
    ...a11y.tinyTargets.map(item => ({ rule: "target-spacing", ...item })),
    ...(a11y.imgNoAlt ? [{ rule: "missing-alt", count: a11y.imgNoAlt }] : []),
  ];
}

// 每个规则独立统计命中、失败、复核和未命中的视口数。同一视口可同时有失败和待复核文字。
export function ruleCoverage(views) {
  const summary = {};
  function add(key, measured, failed = 0, review = 0) {
    const row = summary[key] ??= {measured:0, failed:0, review:0, unobserved:0};
    if (measured) row.measured++;
    else row.unobserved++;
    if (failed) row.failed++;
    if (review) row.review++;
  }
  for (const {contrast,boundaries,a11y} of views) {
    const failures = new Set(boundaries.violations.map(v => v.rule));
    for (const [key,count] of Object.entries(boundaries.coverage)) {
      add(key,count,boundaries.required.includes(key) && !count);
    }
    for (const [rule,key] of Object.entries({
      "field-distance":"formPair", "field-label":"formControl", "stat-columns":"statColumns",
      "stat-last":"statLast", "stat-value":"statValue", "stat-order":"statOrder", "text-clipped":"titleText",
      "viewport-overflow":"viewport", "container-overflow":"containers", "stack-spacing":"pairs",
      "stack-overlap":"pairs", "layout-spacing":"pairs", "overlay-bounds":"overlays", "overlay-clipped":"overlays",
      "image-text-overlap":"images", "render-font":"fonts", "render-gap":"gaps", "render-height":"heights",
      "render-width":"widths", "render-radius":"radii", "render-padding":"padding", "missing-control":"search",
    })) add(rule,boundaries.coverage[key] ?? boundaries.counts[key],failures.has(rule));
    add("contrast",contrast.scanned,contrast.fails.length,contrast.review.length);
    add("contrast.pixels",contrast.pixels?.checked,contrast.pixels?.failed);
    add("heading",a11y.headingCount,a11y.headings.length);
    add("tiny-text",contrast.scanned,a11y.tiny.length);
    add("actions",boundaries.counts.actions,[...failures].some(id=>id.startsWith("action-")));
    add("missing-name",a11y.controls,a11y.missingName.length);
    add("missing-alt",a11y.images,a11y.imgNoAlt);
    add("target-spacing",a11y.tinyTargets.length+a11y.spacedTargets.length,a11y.tinyTargets.length);
    add("keyboard-unreachable",a11y.controls,a11y.keyboardUnreachable.length);
    add("hidden-focusable",a11y.controls,a11y.hiddenFocusable.length);
  }
  return summary;
}
