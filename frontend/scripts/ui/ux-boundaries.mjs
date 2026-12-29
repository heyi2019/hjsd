import { standard } from "./standards.mjs";

// 仅在实际溢出时验证可滚动页签，聚焦不触发点击。恢复原选中项及原始焦点。
export async function measureBoundaries(page) {
  const result = await page.evaluate(inspectBoundaries, standard);
  if (!result.pendingTabs.length && !result.pendingLinks.length) return result;
  const previous = await page.evaluateHandle(() => document.activeElement);
  try {
    for (const index of result.pendingLinks) {
      const link = page.locator("a[href]").nth(index);
      await link.focus({ timeout: 2000 });
      const reached = await link.evaluate(async el => {
        await Promise.allSettled(el.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
          && el.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2));
      });
      if (reached) result.counts.revealed++;
      else result.violations.push({ rule:"action-outside", element:"a", expected:"页内链接聚焦后可见可操作" });
    }
    for (const id of result.pendingTabs) {
      const tab = page.locator('[role=tab][id=' + JSON.stringify(id) + ']');
      const selected = tab.locator("xpath=ancestor::*[@role='tablist'][1]").locator('[role=tab][aria-selected=true]').first();
      await tab.focus({ timeout: 2000 });
      const reached = await tab.evaluate(async el => {
        const end = performance.now() + 1000;
        while (performance.now() < end) {
          const r = el.getBoundingClientRect();
          let complete = r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
          for (let p = el.parentElement; complete && p && p !== document.body; p = p.parentElement) {
            const css = getComputedStyle(p), b = p.getBoundingClientRect();
            if (css.overflowX !== "visible" && (r.left < b.left - 1 || r.right > b.right + 1)) complete = false;
            if (css.overflowY !== "visible" && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) complete = false;
          }
          if (complete && el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2))) return true;
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return false;
      });
      if (reached) result.counts.revealed++;
      else result.violations.push({ rule: "action-clipped", element: id, expected: "聚焦后完整可见且中心点可命中" });
      if (await selected.count()) await selected.focus({ timeout: 2000 });
    }
  } finally {
    await previous.evaluate(el => {
      if (el === document.body) document.activeElement?.blur();
      else if (el?.isConnected) el.focus({ preventScroll: true });
    });
    await previous.dispose();
  }
  return result;
}

// 直接交给 Playwright page.evaluate，在当前文档坐标系内测量，不依赖具体路由或文案。
export function inspectBoundaries(standard) {
  const tolerance = standard.tolerance.geometry; // CSS px，允许子像素取整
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
  const shifted = el => {
    const css = getComputedStyle(el);
    return [css.transform, css.translate, css.scale, css.rotate].some(v => v !== "none");
  };
  const bounds = r => [r.left, r.top, r.right, r.bottom].map(round);
  if (root.scrollWidth > width + tolerance) record("viewport-overflow", root, root.scrollWidth, width);

  // §3–5 使用绝对设计值作参照，避免错误的令牌和组件一起漂移时相互抵消。
  const mobile = root.hasAttribute("data-h5-period") || matchMedia("(max-width:" + standard.viewport.narrow + "px)").matches;
  const side = Number(mobile);
  const coverage = {};
  const required = [];
  const checkedText = new Set();
  const secondary = "button, a, [role=button], [role=status], small, [aria-hidden=true]";
  const pendingTabs = [], pendingLinks = [];
  for (const { key, selector, font, height: size } of standard.controls) {
    if (font && font[side] === null) continue;
    coverage[key] = 0;
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      coverage[key]++;
      if (font) {
        // 标题外层也约束直接文本。附属操作、角标和次级说明按各自的语义验收。
        const heading = el.querySelector("h1,h2,h3,[role=heading]") ?? el;
        for (const text of [el, heading, ...heading.querySelectorAll("*")]) {
          if (text !== el && (!visible(text) || ![...text.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
            || text.closest(secondary) !== el.closest(secondary))) continue;
          if (checkedText.has(text)) continue;
          checkedText.add(text);
          counts.fonts++;
          const actual = parseFloat(getComputedStyle(text).fontSize);
          if (Math.abs(actual - font[side]) > standard.tolerance.type) record("render-font", text, round(actual), font[side], el);
        }
      }
      if (size) {
        counts.heights++;
        if (Math.abs(rect.height - size) > tolerance) record("render-height", el, round(rect.height), size);
      }
    }
  }
  // 搜索外壳和输入文字必须成对出现。其他页面的命中不能抵消当前页的缺项。
  if (coverage.search || coverage.searchText) required.push("search", "searchText");
  const flow = child => visible(child) && child.offsetWidth && child.offsetHeight
    && !["absolute", "fixed"].includes(getComputedStyle(child).position);
  for (const [selector, role] of standard.layouts) {
    coverage[role] = 0;
    for (const el of document.querySelectorAll(role === "filter" ? selector + ", .ui-h5-list-query" : selector)) {
      if (!visible(el) || !el.clientWidth) continue;
      const css = getComputedStyle(el);
      if (!/flex|grid/.test(css.display)) continue;
      coverage[role]++;
      const children = [...el.children].filter(flow);
      const joined = role === "stat" && css.getPropertyValue("--stat-surface").trim() === "joined"
        && children.every(child => {
          const card = getComputedStyle(child);
          const framed = ["Top", "Left", "Bottom", "Right"].every(edge => parseFloat(card["border" + edge + "Width"]) > 0);
          return !framed && card.boxShadow === "none" && (!parseFloat(card.borderRadius) ||
            (card.backgroundColor === "rgba(0, 0, 0, 0)" && card.backgroundImage === "none"));
        });
      for (const prop of ["rowGap", "columnGap"]) {
        if (prop === "columnGap" && css.flexDirection === "column" && css.display === "flex" && css.flexWrap === "nowrap") continue;
        const actual = parseFloat(css[prop]) || 0;
        const target = prop === "rowGap" && el.matches(".ui-stack--compact-heading") ? standard.compactHeading : standard.gaps[role][side];
        counts.gaps++;
        if (actual === 0 && joined) continue;
        if (Math.abs(actual - target) > standard.tolerance.type) record("render-gap", el, { [prop]: round(actual) }, target);
      }
      if (role === "section") continue; // 纵向栈在下面按上下边界逐对检查。
      for (let i = 1; i < children.length; i++) {
        const prev = children[i-1], child = children[i];
        const a = prev.getBoundingClientRect(), b = child.getBoundingClientRect();
        const sameRow = Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > tolerance;
        if (sameRow) {
          if (css.direction === "rtl" || css.flexDirection === "row-reverse") continue;
          const actual = b.left - a.right - autoMargin(prev, "margin-right") - autoMargin(child, "margin-left");
          const gap = parseFloat(css.columnGap) || 0;
          const margins = [getComputedStyle(prev).marginRight, getComputedStyle(child).marginLeft].some(v => Math.abs(parseFloat(v)) > tolerance);
          // 允许网格单元未占满及自由对齐形成的空白，不允许边距叠加和重叠。
          counts.pairs++;
          const moved = (shifted(prev) || shifted(child)) && css.display.includes("flex") &&
            ["normal","flex-start","start"].includes(css.justifyContent);
          if (actual < gap - tolerance || ((margins || moved) && Math.abs(actual - gap) > tolerance)) {
            record("layout-spacing", child, round(actual), gap, el);
          }
        } else if (b.top >= a.top) {
          const row = children.slice(0,i).filter(c => c.getBoundingClientRect().bottom <= b.top + tolerance);
          const bottom = Math.max(...row.map(c => c.getBoundingClientRect().bottom + autoMargin(c,"margin-bottom")));
          const actual = b.top - bottom - autoMargin(child,"margin-top");
          const gap = parseFloat(css.rowGap) || 0;
          if (row.length && (actual < gap - tolerance || (Math.abs(actual-gap) > tolerance && [getComputedStyle(prev).marginBottom, getComputedStyle(child).marginTop]
            .some(v => Math.abs(parseFloat(v)) > tolerance)))) record("layout-spacing", child, round(actual), gap, el);
        }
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

  const layerSelector = '.ant-modal, .ant-drawer-content-wrapper, [role="dialog"], [role="alertdialog"], dialog[open]';
  const overlays = [...document.querySelectorAll(layerSelector)].filter(visible);
  // 在相交区域查询浏览器绘制顺序，避免把 DOM 末尾的低层或被遮住的父弹窗当作前景。
  function above(a, b) {
    if (a.contains(b)) return b;
    if (b.contains(a)) return a;
    const first = a.getBoundingClientRect(), second = b.getBoundingClientRect();
    const x = Math.max(first.left, second.left, 0), y = Math.max(first.top, second.top, 0);
    const right = Math.min(first.right, second.right, width), bottom = Math.min(first.bottom, second.bottom, height);
    if (x < right && y < bottom) {
      for (const node of document.elementsFromPoint((x+right)/2, (y+bottom)/2)) {
        if (a.contains(node)) return a;
        if (b.contains(node)) return b;
      }
    }
    return Number(getComputedStyle(a).zIndex) > Number(getComputedStyle(b).zIndex) ? a : b;
  }
  for (const el of overlays) {
    counts.overlays++;
    const r = el.getBoundingClientRect();
    if (r.left < -tolerance || r.top < -tolerance || r.right > width + tolerance || r.bottom > height + tolerance) {
      record("overlay-bounds", el, bounds(r), [0, 0, width, height]);
    }
  }
  // 复合选择器的展示文字可以接收点击，但遮挡它的外部元素仍须报错。
  function hitControl(el, hit) {
    if (!hit) return false;
    if (el.contains(hit) || (hit.closest("label")?.control === el)) return true;
    if (!el.matches('input[role=combobox][aria-controls][aria-haspopup=listbox]')) return false;
    const group = el.parentElement?.parentElement;
    return group?.contains(hit) && hit.matches("span") && !!hit.textContent.trim()
      && group.querySelectorAll("input,button,[role=combobox]").length === 1;
  }
  // 根元素的溢出为 visible 时，body 的溢出行为由视口接管。
  const viewportBody = getComputedStyle(root).overflow === "visible";
  function clipping(el, rect) {
    let scroll, cut;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (p === document.body && viewportBody) continue;
      const css = getComputedStyle(p);
      if (css.overflowX === "visible" && css.overflowY === "visible") continue;
      const box = p.getBoundingClientRect();
      for (const [overflow, start, end, lo, hi] of [
        [css.overflowX,rect.left,rect.right,box.left,box.right],
        [css.overflowY,rect.top,rect.bottom,box.top,box.bottom],
      ]) {
        if (overflow === "visible" || (start >= lo-tolerance && end <= hi+tolerance)) continue;
        if (overflow === "clip" || overflow === "hidden") cut ??= p;
        else scroll ??= p;
      }
    }
    const outside = rect.left < -tolerance || rect.top < -tolerance || rect.right > width+tolerance || rect.bottom > height+tolerance;
    return cut ?? scroll ?? (outside ? root : null);
  }
  // 短屏下操作可能恰好位于固定栏后。只滚动真实可滚动祖先，复测后恢复，绝不触发点击。
  function reachableAfterScroll(el) {
    const moved = [];
    try {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const css = getComputedStyle(p), doc = p === document.scrollingElement;
        const x = p.scrollWidth > p.clientWidth && (doc || ["auto","scroll"].includes(css.overflowX));
        const y = p.scrollHeight > p.clientHeight && (doc || ["auto","scroll"].includes(css.overflowY));
        if (!x && !y) continue;
        const r = el.getBoundingClientRect(), box = p.getBoundingClientRect();
        const top = doc ? 0 : box.top + p.clientTop, left = doc ? 0 : box.left + p.clientLeft;
        moved.push([p, p.scrollTop, p.scrollLeft]);
        p.scrollTo({ top: p.scrollTop + (y ? r.top + r.height / 2 - top - p.clientHeight / 2 : 0),
          left: p.scrollLeft + (x ? r.left + r.width / 2 - left - p.clientWidth / 2 : 0), behavior: "instant" });
        const next = el.getBoundingClientRect();
        if (!clipping(el,next) && hitControl(el, document.elementFromPoint(next.left + next.width / 2, next.top + next.height / 2))) return true;
      }
      return false;
    } finally {
      for (const [p, top, left] of moved.reverse()) p.scrollTo({ top, left, behavior: "instant" });
    }
  }

  // 只对当前浮层（或无浮层时的页面）做命中测试，避免把遮罩下的按钮算成缺陷。
  const active = overlays.length ? overlays.reduce(above) : document;
  for (const el of active.querySelectorAll('button, a[href], [role="button"], input, textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="tab"]')) {
    if (!visible(el) || el.matches(':disabled, [aria-disabled="true"]')) continue;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!r.width || !r.height) continue;
    if (getComputedStyle(el).pointerEvents === "none" && !hitControl(el, document.elementFromPoint(x,y))) {
      record("action-unreachable", el, "pointer-events:none", "可操作或显式禁用");
      continue;
    }
    const clip = clipping(el, r);
    if (clip) {
      if (reachableAfterScroll(el)) { counts.revealed++; continue; }
      if (el.matches('a[href^="#"]') && el.hash && document.getElementById(el.hash.slice(1))) {
        pendingLinks.push([...document.querySelectorAll("a[href]")].indexOf(el));
        continue;
      }
      if (el.matches('[role=tab][aria-selected=false][id]') && el.closest('[role=tablist]') && clip.scrollWidth > clip.clientWidth) {
        pendingTabs.push(el.id);
        continue;
      }
      record(clip === root ? "action-outside" : "action-clipped", el, bounds(r),
        clip === root ? [0,0,width,height] : bounds(clip.getBoundingClientRect()), clip);
      continue;
    }
    counts.actions++;
    const hit = document.elementFromPoint(x, y);
    if (hitControl(el, hit)) continue;
    if (reachableAfterScroll(el)) counts.revealed++;
    else record("action-covered", el, hit ? describe(hit) : null, "中心点命中自身或子元素");
  }
  return { checked: counts.viewport + counts.containers + counts.pairs + counts.overlays + counts.actions
    + counts.fonts + counts.heights + counts.gaps, counts, coverage, required, pendingTabs, pendingLinks, violations };
}
