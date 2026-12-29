// 直接交给 Playwright page.evaluate，在当前文档坐标系内测量，不依赖具体路由或文案。
export function inspectBoundaries() {
  const tolerance = 1; // CSS px，允许子像素取整
  const root = document.documentElement;
  const width = root.clientWidth, height = root.clientHeight;
  const violations = [];
  const counts = { viewport: 1, containers: 0, pairs: 0, overlays: 0, actions: 0, revealed: 0, fonts: 0, heights: 0, gaps: 0 };
  const round = value => Math.round(value * 100) / 100;
  const describe = el => el.localName + [...el.classList].slice(0, 3).map(c => "." + c).join("");
  const record = (rule, el, actual, expected, parent) => {
    violations.push({ rule, element: describe(el), parent: parent && describe(parent), actual, expected });
  };
  const visible = el => el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && !el.closest('[hidden], [inert], [aria-hidden="true"]');
  // 自动外边距分配容器余量，不能与手写外边距产生的额外留白混为一谈。
  const autoMargin = (el, side) => el.computedStyleMap().get(side)?.toString() === "auto"
    ? parseFloat(getComputedStyle(el).getPropertyValue(side)) || 0 : 0;
  const bounds = r => [r.left, r.top, r.right, r.bottom].map(round);
  if (root.scrollWidth > width + tolerance) record("viewport-overflow", root, root.scrollWidth, width);

  // §3–5 使用绝对设计值作参照，避免错误的令牌和组件一起漂移时相互抵消。
  const mobile = root.hasAttribute("data-h5-period") || matchMedia("(max-width: 640px)").matches;
  const controls = [
    [".ant-card-head-title, .ui-card-heading", mobile ? 15 : 16],
    [".ant-modal-title, .ant-drawer-title", mobile ? 15 : 18],
    [".ui-filter-search, .ui-search-field", null, 36],
    [":is(.ui-filter-search,.ui-search-field) input, input.ui-search-field", mobile ? 16 : 14],
    [".ui-toolbar-select", 14, 36],
    [".ui-h5-list-query .ui-filter-toggle", 13, 36],
    [".h5-toolbar-action", 14, 36],
  ];
  if (!mobile) controls.push([".ui-export-button", 14, 36]);
  for (const [selector, font, size] of controls) {
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (font) {
        counts.fonts++;
        const actual = parseFloat(getComputedStyle(el).fontSize);
        if (Math.abs(actual - font) > 0.1) record("render-font", el, round(actual), font);
      }
      if (size) {
        counts.heights++;
        if (Math.abs(rect.height - size) > tolerance) record("render-height", el, round(rect.height), size);
      }
    }
  }
  const layouts = [
    [".ui-stack", mobile ? 8 : 16],
    [".ui-stat-row", mobile ? 8 : 14],
    [".ui-filter-bar, .ui-h5-list-query", mobile ? 8 : 10],
    [".form-cols-2", mobile ? 8 : 12],
  ];
  for (const [selector, expected] of layouts) {
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el) || !el.clientWidth) continue;
      const css = getComputedStyle(el);
      if (!/flex|grid/.test(css.display)) continue;
      for (const prop of ["rowGap", "columnGap"]) {
        if (prop === "columnGap" && css.flexDirection === "column" && css.display === "flex" && css.flexWrap === "nowrap") continue;
        const actual = parseFloat(css[prop]) || 0;
        const target = prop === "rowGap" && el.matches(".ui-stack--compact-heading") ? 8 : expected;
        counts.gaps++;
        // 共享底板的连续统计可零间距，紧凑分组按 §4 使用独立布局。
        if (actual === 0 && el.matches(".ui-stat-row")) continue;
        if (Math.abs(actual - target) > 0.1) record("render-gap", el, { [prop]: round(actual) }, target);
      }
    }
  }

  for (const el of document.querySelectorAll("main, .page-content, .ui-stack, .ui-filter-bar, .ui-stat-row, .form-cols-2, .ant-modal-body, .ant-drawer-body")) {
    if (!visible(el) || !el.clientWidth) continue;
    counts.containers++;
    const css = getComputedStyle(el);
    const scrollable = ["auto", "scroll"].includes(css.overflowX);
    const box = el.getBoundingClientRect();
    const left = box.left + el.clientLeft, right = left + el.clientWidth;
    const stack = el.matches(".ui-stack") && css.display === "flex" && css.flexDirection === "column"
      && css.flexWrap === "nowrap" && ["normal", "start", "flex-start"].includes(css.justifyContent);
    let previous;
    for (const child of el.children) {
      if (!visible(child)) continue;
      const style = getComputedStyle(child);
      if (["absolute", "fixed"].includes(style.position)) continue;
      const rect = child.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      // 允许独立滚动区域的内容超宽，但滚动容器本身仍受外层约束。
      if (!scrollable && (rect.left < left - tolerance || rect.right > right + tolerance)) {
        record("container-overflow", child, [round(rect.left), round(rect.right)], [round(left), round(right)], el);
      }
      if (!stack) continue;
      if (previous) {
        counts.pairs++;
        const actual = rect.top - previous.bottom - previous.autoEnd - autoMargin(child, "margin-top");
        const gap = parseFloat(css.rowGap) || 0;
        if (actual < -tolerance) record("stack-overlap", child, round(actual), 0, el);
        else if (Math.abs(actual - gap) > tolerance) record("stack-spacing", child, round(actual), gap, el);
      }
      previous = { bottom: rect.bottom, autoEnd: autoMargin(child, "margin-bottom") };
    }
  }

  const overlays = [...document.querySelectorAll('.ant-modal, .ant-drawer-content-wrapper, [role="dialog"]')]
    .filter(el => visible(el) && !el.parentElement?.closest('.ant-modal, .ant-drawer-content-wrapper, [role="dialog"]'));
  for (const el of overlays) {
    counts.overlays++;
    const r = el.getBoundingClientRect();
    if (r.left < -tolerance || r.top < -tolerance || r.right > width + tolerance || r.bottom > height + tolerance) {
      record("overlay-bounds", el, bounds(r), [0, 0, width, height]);
    }
  }
  // 短屏下操作可能恰好位于固定栏后。只滚动真实可滚动祖先，复测后恢复，绝不触发点击。
  function reachableAfterScroll(el) {
    const moved = [];
    try {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p.scrollHeight <= p.clientHeight || (p !== document.scrollingElement
          && !["auto", "scroll"].includes(getComputedStyle(p).overflowY))) continue;
        if (["hidden", "clip"].includes(getComputedStyle(p).overflowY)) continue;
        const r = el.getBoundingClientRect();
        const top = p === document.scrollingElement ? 0 : p.getBoundingClientRect().top + p.clientTop;
        moved.push([p, p.scrollTop]);
        p.scrollTo({ top: p.scrollTop + r.top + r.height / 2 - top - p.clientHeight / 2, behavior: "instant" });
        const next = el.getBoundingClientRect();
        if (el.contains(document.elementFromPoint(next.left + next.width / 2, next.top + next.height / 2))) return true;
      }
      return false;
    } finally {
      for (const [p, top] of moved.reverse()) p.scrollTo({ top, behavior: "instant" });
    }
  }

  // 只对当前浮层（或无浮层时的页面）做命中测试，避免把遮罩下的按钮算成缺陷。
  const active = overlays.at(-1) ?? document;
  for (const el of active.querySelectorAll('button, a[href], [role="button"]')) {
    if (!visible(el) || el.matches(':disabled, [aria-disabled="true"]') || getComputedStyle(el).pointerEvents === "none") continue;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= width || y >= height || !r.width || !r.height) continue;
    // 滚动区域尚未露出的操作另由滚动交互用例检查。
    let clipped = false;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      const style = getComputedStyle(p), box = p.getBoundingClientRect();
      if ((style.overflowX !== "visible" && (x < box.left || x >= box.right))
        || (style.overflowY !== "visible" && (y < box.top || y >= box.bottom))) {
        clipped = true;
        break;
      }
    }
    if (clipped) continue;
    counts.actions++;
    const hit = document.elementFromPoint(x, y);
    if (el.contains(hit)) continue;
    if (reachableAfterScroll(el)) counts.revealed++;
    else record("action-covered", el, hit ? describe(hit) : null, "中心点命中自身或子元素");
  }
  return { checked: counts.viewport + counts.containers + counts.pairs + counts.overlays + counts.actions
    + counts.fonts + counts.heights + counts.gaps, counts, violations };
}
