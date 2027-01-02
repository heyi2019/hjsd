import { standard } from "./standards.mjs";

// 让巡检和日常冒烟共用同一套只读展开操作，调用方完成取证后还原。
export async function* expandedFilters(page) {
  const toggles = page.locator('.ui-filter-toggle[aria-expanded]:visible');
  const total = await toggles.count();
  for (let index=0; index<total; index++) {
    const toggle = toggles.nth(index);
    if (await toggle.getAttribute("aria-expanded") === "true") continue;
    await toggle.click({timeout:3000});
    try {
      const handle = await toggle.elementHandle();
      await page.waitForFunction(button => button.getAttribute("aria-expanded") === "true" &&
        document.getElementById(button.getAttribute("aria-controls"))?.getBoundingClientRect().height,
        handle, {timeout:3000});
      const sample = await measureBoundaries(page);
      sample.required.push("expanded","filter","toggle");
      yield [index,sample];
    } finally {
      await toggle.click({timeout:3000});
    }
  }
}

// 仅在实际溢出时验证可滚动页签，聚焦不触发点击。恢复原选中项及原始焦点。
export async function waitForStableLayout(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const running = document.getAnimations().filter(a => a.playState === "running" && a.playbackRate > 0 &&
      a.effect?.getComputedTiming().endTime / a.playbackRate <= 1000);
    await Promise.allSettled(running.map(a=>a.finished));
  });
}

export async function measureBoundaries(page) {
  await waitForStableLayout(page);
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
  const counts = { instances:0, viewport: 1, containers: 0, pairs: 0, overlays: 0, images: 0, padding: 0, actions: 0, revealed: 0, fonts: 0, heights: 0, widths: 0, radii: 0, gaps: 0 };
  const round = value => Math.round(value * 100) / 100;
  const describe = el => el.localName + [...el.classList].slice(0, 3).map(c => "." + c).join("");
  const record = (rule, el, actual, expected, parent) => {
    violations.push({ rule, element: describe(el), parent: parent && describe(parent), actual, expected });
  };
  const visible = el => el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && !el.closest('[hidden], [inert], [aria-hidden="true"]');
  // 自动外边距分配容器余量，不能与手写外边距产生的额外留白混为一谈。
  const autoMargin = (el, side) => el.computedStyleMap?.().get(side)?.toString() === "auto"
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
  const allVisible = selector => [...document.querySelectorAll(selector)].filter(el =>
    visible(el) && el.getBoundingClientRect().width && el.getBoundingClientRect().height);
  // 保留样本内的匿名节点序号。合并时从实例重算基准，不依赖清点数和测量数。
  const inventory = {component:{},layout:{},interaction:{}};
  const instanceIds = {};
  const ids = new Map();
  function remember(key,elements) {
    const entries = instanceIds[key] ??= [];
    for (const el of elements) {
      if (!ids.has(el)) ids.set(el,ids.size+1);
      entries.push(ids.get(el));
    }
  }
  for (const {key,selector,font} of standard.controls) {
    if (font?.[side] !== null) inventory.component[key] = allVisible(selector).length;
  }
  inventory.component.dialog = Math.max(inventory.component.dialog,
    allVisible(".ant-modal-content,.ant-drawer-content").length);
  for (const [selector,key] of standard.layouts) {
    inventory.layout[key] = allVisible(key === "filter" ? selector + ", .ui-h5-list-query" : selector).length;
  }
  for (const {key,selector} of standard.controls) {
    if (!Object.hasOwn(inventory.component,key)) continue;
    const elements = allVisible(selector);
    const dialogs = key === "dialog" ? allVisible(".ant-modal-content,.ant-drawer-content") : [];
    remember(key,dialogs.length > elements.length ? dialogs : elements);
  }
  for (const [selector,key] of standard.layouts)
    remember(key,allVisible(key === "filter" ? selector + ", .ui-h5-list-query" : selector));
  const expanded = allVisible('.ui-filter-toggle[aria-expanded="true"]');
  const errors = allVisible('.ant-form-item-explain-error');
  inventory.interaction.expanded = expanded.length;
  inventory.interaction.validation = errors.length;
  inventory.interaction.drawerLoop = allVisible(".ant-drawer-content").length;
  remember("expanded",expanded);
  remember("validation",errors);
  remember("drawerLoop",allVisible(".ant-drawer-content"));
  coverage.expanded = expanded.filter(toggle => {
    const panel = document.getElementById(toggle.getAttribute("aria-controls"));
    return panel && visible(panel) && panel.getBoundingClientRect().height;
  }).length;
  coverage.validation = errors.filter(el => el.textContent.trim() && el.closest(".ant-form-item-has-error")).length;
  // 由未参与尺寸测量的语义或外层容器推导目标，避免所有视口同时漏掉同类内层节点。
  if (coverage.search || coverage.searchText || allVisible('[role=searchbox],input[type=search],input[enterkeyhint=search],.ant-input-search').length)
    required.push("search", "searchText");
  if (allVisible(".ui-desktop-toolbar,.ui-h5-list-query").length) required.push("filter");
  if (mobile && allVisible(".ui-h5-list-query").length) required.push("toggle");
  if (allVisible(".ui-stat-row > .ui-stat").length) required.push("stat");
  // 独立容器按最近的归属检查，防止其它实例或嵌套工具栏补足当前容器。
  function expectInside(owner, selector, key) {
    for (const el of allVisible(owner)) {
      counts.instances++;
      const found = [...el.querySelectorAll(selector)].some(child =>
        child.closest(owner) === el && visible(child) && child.offsetWidth && child.offsetHeight);
      if (!found) record("missing-control",el,0,key);
    }
  }
  if (mobile) expectInside(".ui-h5-list-query",".ui-filter-toggle","toggle");
  expectInside(".ant-modal-content,.ant-drawer-content",".ant-modal-title,.ant-drawer-title","dialog");
  const edges = ["Top", "Right", "Bottom", "Left"];
  const corners = ["TopLeft","TopRight","BottomLeft","BottomRight"];
  function radius(el, expected) {
    const css = getComputedStyle(el);
    const values = corners.map(key => css["border" + key + "Radius"]);
    counts.radii++;
    if (values.some(v => !v.endsWith("px") || Math.abs(parseFloat(v) - expected) > standard.tolerance.type)) {
      record("render-radius", el, values, expected);
    }
  }
  function fontSize(el, expected, pseudo = null) {
    const value = parseFloat(getComputedStyle(el, pseudo).fontSize);
    counts.fonts++;
    if (Math.abs(value - expected) > standard.tolerance.type) record("render-font", el, round(value), expected);
  }
  function checkHeight(el, expected, minimum = false) {
    const actual = el.getBoundingClientRect().height;
    counts.heights++;
    if (actual < expected - tolerance || (!minimum && actual > expected + tolerance)) {
      record("render-height", el, round(actual), minimum ? ">=" + expected : expected);
    }
  }
  // 外框负责尺寸，内层输入负责文字。组合控件只测一次外框，多选可随标签增高。
  const form = standard.form;
  const labelSelector = ".ant-form-item-label > label, .business-registration-field__label, .form-field__label";
  function fieldSize(el, label = false) {
    if (!mobile || el.closest(".h5-create-form,.h5-form-cards")) return label ? form.label[side] : form.input;
    const group = el.closest(".business-registration-section__fields,.business-registration-group__fields,.business-registration-field");
    return form.tiers[group?.matches(".business-registration-field") ? 2 : group?.matches(".business-registration-group__fields") ? 1 : 0];
  }
  function readableLabel(label) {
    if (!visible(label) || !label.innerText.trim()) return false;
    const range = document.createRange();
    range.selectNodeContents(label);
    let {left,right,top,bottom} = range.getBoundingClientRect();
    // 固定定位脱离普通滚动祖先。浏览器仍会报告由 transform 等建立的定位容器。
    let fixed = false, containingBlock = null;
    for (let node = label; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node === containingBlock) fixed = false;
      const applyOverflow = !fixed;
      if (style.position === "fixed") {
        containingBlock = node.offsetParent;
        fixed = true;
      }
      if (/^(circle|ellipse)\(0(?:px|%|\s|\))/.test(style.clipPath)) return false;
      const inset = style.clipPath.match(/^inset\(([^)]+)\)/);
      if (!applyOverflow && !inset) continue;
      const x = applyOverflow && /^(hidden|clip)$/.test(style.overflowX);
      const y = applyOverflow && /^(hidden|clip)$/.test(style.overflowY);
      // 可滚动区域中的文字可以随滚动露出。外层裁切须检查滚动窗口本身。
      const scrollX = applyOverflow && /^(auto|scroll)$/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
      const scrollY = applyOverflow && /^(auto|scroll)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
      if (!inset && !x && !y && !scrollX && !scrollY) continue;
      const box = node.getBoundingClientRect();
      if (scrollX) { left = box.left; right = box.right; }
      if (scrollY) { top = box.top; bottom = box.bottom; }
      const [t,r=t,b=t,l=r] = inset ? inset[1].split(" round ")[0].split(/\s+/) : ["0"];
      const px = (v,size) => parseFloat(v) * (v.endsWith("%") ? size/100 : 1);
      if (x || inset) {
        left = Math.max(left,box.left+px(l,box.width));
        right = Math.min(right,box.right-px(r,box.width));
      }
      if (y || inset) {
        top = Math.max(top,box.top+px(t,box.height));
        bottom = Math.min(bottom,box.bottom-px(b,box.height));
      }
      if (right-left < 2 || bottom-top < 2) return false;
    }
    return true;
  }
  for (const key of ["formControl","formLabel","formPair"]) remember(key,[]);
  inventory.component.formControl = inventory.component.formLabel = inventory.component.formPair = 0;
  coverage.formRow = 0;
  coverage.formPair = coverage.formControl = coverage.formLabel = coverage.formSubmit = 0;
  for (const container of allVisible(".business-registration-form")) {
    const compact = container.closest(".compact-form-modal");
    const paired = new Map();
    const nodes = selector => [...container.querySelectorAll(selector)].filter(el => visible(el) && el.offsetWidth && el.closest(".business-registration-form") === container);
    const measuredLabels = new Set();
    function measureLabel(label) {
      if (measuredLabels.has(label)) return;
      measuredLabels.add(label);
      coverage.formLabel++;
      fontSize(label, label.matches("thead th") ? standard.tableHeader : fieldSize(label,true));
    }
    // 先按实际控件外框、可读标签和独立配对单元清点，再执行尺寸检查。
    const controls = nodes("textarea,select,input:not([type=hidden],[type=radio],[type=checkbox],[type=submit],[type=reset],[type=button],[type=image],[type=file],[type=range],[type=color]),.ant-input-affix-wrapper,.ant-input-number-affix-wrapper,.ant-input-number,.ant-picker,.ant-select-selector").filter(el =>
      !el.parentElement.closest(".ant-input-affix-wrapper,.ant-input-number-affix-wrapper,.ant-input-number,.ant-picker,.ant-select-selector"));
    const labelsInForm = new Set(nodes(labelSelector).filter(readableLabel));
    // 详情字段可以使用定义列表、行标题或单层表头。只接受同一字段或同一列的可见标签。
    function structuralLabel(el) {
      const cell = el.closest("dd,td");
      if (!cell || !container.contains(cell)) return;
      const previous = cell.previousElementSibling;
      if (cell.matches("dd")) return previous?.matches("dt") ? previous : undefined;
      if (previous?.matches("th:not([scope=col])")) return previous;
      const table = cell.closest("table");
      const head = table?.tHead;
      if (head?.rows.length !== 1 || head.querySelector("[colspan]:not([colspan='1'])") ||
          cell.parentElement.querySelector("[colspan]:not([colspan='1'])")) return;
      const header = head.rows[0].cells[cell.cellIndex];
      if (header?.matches("th:not([scope=row])")) return header;
    }
    const pairUnits = new Set();
    const groupSelector = ".ant-picker-range,.ant-input-compact,.ant-space-compact,[role=group]";
    const groupFor = el => {
      const group = el.closest(groupSelector);
      const field = el.closest("td,dd,.ant-form-item-row,.business-registration-field,.form-field");
      return group && (!field || field.contains(group)) ? group : null;
    };
    for (const el of controls) {
      const entry = el.matches("textarea,input,select") ? el : el.querySelector("textarea,input:not([type=hidden])");
      const refs = (entry?.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
      for (const label of [...(entry?.labels ?? []),...refs.map(id=>document.getElementById(id))])
        if (label && readableLabel(label)) labelsInForm.add(label);
      const structural = structuralLabel(el);
      if (structural && readableLabel(structural)) labelsInForm.add(structural);
      pairUnits.add(groupFor(el) ?? el);
    }
    remember("formControl",controls);
    remember("formLabel",labelsInForm);
    remember("formPair",pairUnits);
    inventory.component.formControl += controls.length;
    inventory.component.formLabel += labelsInForm.size;
    inventory.component.formPair += pairUnits.size;
    for (const label of labelsInForm) measureLabel(label);
    for (const el of controls) {
      const small = compact || el.matches(".ant-picker-small,.ant-input-sm,.ant-input-number-sm") ||
        el.closest(".ant-select-sm,.ant-input-compact,.ant-space-compact");
      coverage.formControl++;
      const multiline = el.matches("textarea") || !!el.querySelector("textarea");
      if (!small) checkHeight(el, form.height, multiline || !!el.closest(".ant-select-multiple"));
      if (!small && !multiline) radius(el,form.radius[side]);
      const entries = el.matches("input,textarea,select") ? [el] : [...el.querySelectorAll("textarea,input:not([type=hidden]),.ant-select-selection-item,.ant-select-selection-placeholder")].filter(visible);
      const size = fieldSize(el);
      for (const text of entries) {
        const ios = mobile && text.matches("input,textarea") && CSS.supports("-webkit-touch-callout","none");
        fontSize(text, ios ? standard.touchInput : size);
        if (text.matches(":placeholder-shown") && text.placeholder) fontSize(text, size, "::placeholder");
      }
      const row = el.closest(".ant-form-item-row,.business-registration-field,.form-field");
      const references = (entries[0]?.getAttribute("aria-labelledby") ?? "").split(/\s+/)
        .map(id => id && document.getElementById(id)).filter(Boolean);
      const group = groupFor(el);
      const local = [...row?.querySelectorAll(labelSelector) ?? []].filter(label =>
        label.closest(".ant-form-item-row,.business-registration-field,.form-field") === row &&
        (!label.htmlFor || el.contains(label.control) || group?.contains(label.control)));
      const labels = [...(entries[0]?.labels ?? []), ...references, ...local];
      const structural = structuralLabel(el);
      if (!row && structural) labels.push(structural);
      const label = labels.find(readableLabel);
      if (!label) {
        record("field-label",el,0,"可见字段标签");
        continue;
      }
      // 复合字段共用一枚标签，仅首个外框和标签配对。行高不包含下方校验提示。
      measureLabel(label);
      const column = label === structural && label.closest("thead");
      const pairKey = column ? el.closest("td") : label;
      if (paired.has(pairKey)) {
        if (!group || paired.get(pairKey) !== group) record("field-label",el,0,"独立字段须有独立可见标签");
        continue;
      }
      paired.set(pairKey,group);
      coverage.formPair++;
      counts.gaps++;
      const a = label.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (column) {
        if (a.bottom > b.top + tolerance || b.right <= a.left || b.left >= a.right)
          record("field-distance",el,0,"输入框与所属列标题上下对齐",label);
        continue;
      }
      const horizontal = b.left - a.right;
      const offset = (a.top + a.bottom - b.top - (multiline ? b.top + form.height : b.bottom)) / 2;
      if (Math.abs(horizontal - form.labelGap) > tolerance ||
          (multiline && (a.bottom <= b.top || a.top >= b.top + form.height)) ||
          (!multiline && a.height <= form.height && b.height <= form.height + tolerance && Math.abs(offset) > tolerance)) {
        record("field-distance",el,{gap:round(horizontal),offset:round(offset)},{gap:form.labelGap,offset:0},label);
      }
    }
    for (const group of nodes(".business-registration-section__fields,.business-registration-group__fields,.adaptive-form-grid")) {
      const css = getComputedStyle(group);
      if (!/grid|flex/.test(css.display) || group.children.length < 2) continue;
      const actual = parseFloat(css.rowGap) || 0;
      counts.gaps++;
      if (Math.abs(actual - form.gap[side]) > standard.tolerance.type) record("render-gap", group, {rowGap:actual},form.gap[side]);
      // 按实际边界合并同排多列，行底包含校验提示。下一排从首个可见字段起算。
      const boxes = [...group.children].filter(child => visible(child) &&
        !["absolute","fixed"].includes(getComputedStyle(child).position))
        .map(child => child.getBoundingClientRect()).filter(box => box.width && box.height)
        .sort((a,b) => a.top - b.top || a.left - b.left);
      let bottom;
      const rowBoxes = [];
      for (const box of boxes) {
        const sameColumn = rowBoxes.some(r => Math.min(r.right,box.right)-Math.max(r.left,box.left)>tolerance);
        if (bottom !== undefined && (sameColumn || box.top >= bottom - tolerance)) {
          rowBoxes.length = 0;
          const distance = box.top - bottom;
          coverage.formRow++;
          counts.gaps++;
          if (Math.abs(distance - form.gap[side]) > tolerance)
            record("render-gap",group,{rowDistance:round(distance)},form.gap[side]);
        }
        rowBoxes.push(box);
        bottom = Math.max(bottom ?? box.bottom,box.bottom);
      }
    }
  }
  for (const button of allVisible(".business-registration-form button[type=submit], .business-registration-modal .ant-modal-footer button[type=submit]")) {
    if (button.closest(".compact-form-modal")) continue;
    coverage.formSubmit++;
    checkHeight(button, form.height);
    radius(button, form.radius[side]);
    fontSize(button,form.submit[side]);
  }
  const flow = child => visible(child) && child.offsetWidth && child.offsetHeight
    && !["absolute", "fixed"].includes(getComputedStyle(child).position);
  const joinedStats = row => getComputedStyle(row).getPropertyValue("--stat-surface").trim() === "joined"
      && [...row.children].filter(flow).every(child => {
        const card = getComputedStyle(child);
        const framed = ["Top", "Left", "Bottom", "Right"].every(edge => parseFloat(card["border" + edge + "Width"]) > 0);
        return !framed && card.boxShadow === "none" && (!parseFloat(card.borderRadius) ||
          (card.backgroundColor === "rgba(0, 0, 0, 0)" && card.backgroundImage === "none"));
      });
  coverage.illustratedStat = coverage.desktopStat = 0;
  coverage.statColumns = coverage.statLast = coverage.statValue = coverage.statOrder = 0;
  if (!mobile) {
    const card = standard.desktopStat;
    for (const row of allVisible(".desktop-center .ui-stat-row:has(.desktop-metric-icon), .desktop-ledger .ledger-metrics")) {
      const items = [...row.children].filter(el => flow(el) && el.matches(".ui-stat"));
      const style = getComputedStyle(row);
      const width = row.getBoundingClientRect().width - ["paddingLeft","paddingRight","borderLeftWidth","borderRightWidth"]
        .reduce((sum,key) => sum + parseFloat(style[key]),0);
      const cols = items.length === 3 ? (width >= card.triple ? 3 : 1)
        : items.length === 4 ? (width >= card.four ? 4 : width >= card.double ? 2 : 1) : null;
      const lines = [];
      for (const el of items) {
        coverage.desktopStat++;
        checkHeight(el,card.minHeight,true);
        radius(el,card.radius);
        const css = getComputedStyle(el);
        const padding = edges.map(key => parseFloat(css["padding" + key]));
        counts.padding++;
        if (padding.some((n,i) => Math.abs(n-card.padding[i])>standard.tolerance.type)) record("render-padding",el,padding,card.padding);
        const {top,left} = el.getBoundingClientRect();
        if (!lines.length || Math.abs(lines.at(-1).top-top)>tolerance) lines.push({top,left:[]});
        lines.at(-1).left.push(left);
      }
      if (cols) coverage.statColumns++;
      if (cols && lines.some(line => line.left.length !== cols || line.left.some((x,i) => i && x <= line.left[i-1]))) {
        record("stat-columns",row,lines.map(line=>line.left.length),cols);
      }
    }
  } else {
    const card = standard.illustratedStat;
    for (const el of allVisible(".ui-stat-row > .ui-stat:has(.desktop-metric-icon, svg[data-kind])")) {
      if (joinedStats(el.parentElement)) continue;
      if (![...el.querySelectorAll(".desktop-metric-icon, svg[data-kind]")].some(icon => icon.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))) continue;
      coverage.illustratedStat++;
      const siblings = [...el.parentElement.children].filter(flow);
      if (siblings.length > 1 && siblings.length % 2 && siblings.at(-1) === el) {
        coverage.statLast++;
        const rects = siblings.map(node => node.getBoundingClientRect());
        const span = Math.max(...rects.map(r=>r.right)) - Math.min(...rects.map(r=>r.left));
        if (rects.at(-1).width < span-tolerance) record("stat-last",el,round(rects.at(-1).width),round(span));
      }
      const label = el.querySelector(".ui-stat__label");
      const value = el.querySelector(".ui-stat__value");
      if (value && visible(value)) {
        coverage.statValue++;
        for (const node of [value,...value.querySelectorAll(".ui-money")].filter(visible)) {
          if (node === value && node.querySelector(".ui-money")) continue;
          const size = parseFloat(getComputedStyle(node).fontSize);
          counts.fonts++;
          if (size < card.minValue-standard.tolerance.type || size > card.maxValue+standard.tolerance.type)
            record("stat-value",node,round(size),[card.minValue,card.maxValue]);
        }
        if (label && visible(label)) coverage.statOrder++;
        if (label && visible(label) && label.getBoundingClientRect().bottom > value.getBoundingClientRect().top + tolerance)
          record("stat-order",value,bounds(value.getBoundingClientRect()),"数值位于标签下方");
      }
      checkHeight(el,card.minHeight,true);
      radius(el,card.radius);
      const css = getComputedStyle(el);
      const padding = edges.map(key => parseFloat(css["padding" + key]));
      counts.padding++;
      if (padding.some(n => Math.abs(n-card.padding)>standard.tolerance.type)) record("render-padding",el,padding,card.padding);
    }
  }
  // Range 返回的是排版框。取文字、图标和各自裁切区域的交集，读屏专用文字没有可见面积。
  function paintedOverlap(line, box, text, image, item) {
    let left = Math.max(line.left,box.left), right = Math.min(line.right,box.right);
    let top = Math.max(line.top,box.top), bottom = Math.min(line.bottom,box.bottom);
    if (right - left <= tolerance || bottom - top <= tolerance) return false;
    for (const node of [text,image]) {
      for (let p = node; p && p !== item.parentElement; p = p.parentElement) {
        const css = getComputedStyle(p);
        if (css.clipPath === "inset(50%)") return false;
        if (css.overflowX === "visible" && css.overflowY === "visible") continue;
        const r = p.getBoundingClientRect();
        if (css.overflowX !== "visible") {
          left = Math.max(left,r.left);
          right = Math.min(right,r.right);
        }
        if (css.overflowY !== "visible") {
          top = Math.max(top,r.top);
          bottom = Math.min(bottom,r.bottom);
        }
      }
    }
    return right - left > tolerance && bottom - top > tolerance;
  }
  // 图标即便不接收点击也能遮住文字。只对同一列表项、卡片或工具栏内的实际文本行测量。
  // aria-hidden 的装饰图标仍会绘制，不能因读屏隐藏而忽略。SVG 自身文字由 contains 排除。
  for (const image of document.querySelectorAll("img, .game-icon, .anticon, [role=img], svg, [data-ui-icon]")) {
    if (!image.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) || !image.getClientRects().length ||
        image.parentElement?.closest("svg,.anticon,[role=img],[data-ui-icon]")) continue;
    const item = image.closest('.h5-card-row, .h5-card-button, .ui-card-heading, .ui-filter-bar, .ui-stat, .h5-record, [role="toolbar"], [role="listitem"], li');
    if (!item) continue;
    counts.images++;
    const box = image.getBoundingClientRect();
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.data.trim() || image.contains(text) || !visible(text.parentElement)) continue;
      range.selectNodeContents(text);
      const overlap = [...range.getClientRects()].some(line => paintedOverlap(line,box,text.parentElement,image,item));
      if (overlap) {
        record("image-text-overlap", image, describe(text.parentElement), "图标与文字分离", item);
        break;
      }
    }
  }
  // 在每个工具栏内部检查配对，避免另一个工具栏的正常输入抵消本处缺项。
  for (const el of allVisible(".ui-filter-search, .ui-search-field")) {
    counts.instances++;
    if (!el.matches("input") && ![...el.querySelectorAll("input")].some(visible)) {
      record("missing-control", el, 0, "可见搜索输入");
    }
  }
  // 根元素的溢出为 visible 时，body 的溢出行为由视口接管。
  const viewportBody = getComputedStyle(root).overflow === "visible";
  coverage.titleText = 0;
  const titles = ":is(.ui-card-heading,.ant-card-head-title,.ant-modal-title,.ant-drawer-title,[role=heading],h1,h2,h3,h4,h5,h6)";
  for (const el of allVisible(titles + "," + titles + " *")) {
    if (!(el instanceof HTMLElement) || !el.innerText.trim() || getComputedStyle(el).clipPath === "inset(50%)") continue;
    coverage.titleText++;
    const css = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if ((el.scrollWidth > el.clientWidth + tolerance && el.clientWidth && ["hidden","clip"].includes(css.overflowX))
      || (el.scrollHeight > el.clientHeight + tolerance && el.clientHeight && ["hidden","clip"].includes(css.overflowY)) || (clippedByAncestor(el,box) && !reachableAfterScroll(el))) {
      const compact = text => text?.replace(/\s+/g,"") || "";
      const title = compact(el.innerText);
      const owner = el.closest(titles);
      const descriptions = [el,owner].map(node=>node.getAttribute("aria-describedby")).join(" ").split(/\s+/)
        .map(id => id && document.getElementById(id)?.textContent).join(" ");
      if (title && ![el.title,owner.title,descriptions].some(value => compact(value).includes(title))) {
        record("text-clipped", el, [el.scrollWidth,el.scrollHeight], [el.clientWidth,el.clientHeight]);
      }
    }
  }
  for (const el of allVisible(".ant-pagination-item,.ant-pagination-prev,.ant-pagination-next,.ant-pagination-options .ant-select-selector")) {
    const actual = el.getBoundingClientRect().height;
    counts.heights++;
    if (Math.abs(actual - standard.paginationHeight) > tolerance) record("render-height", el, round(actual), standard.paginationHeight);
  }
  if (!mobile) {
    const t = standard.toolbar;
    for (const [selector, min, max = min] of [
      [".ui-filter-search",t.search], [".ant-picker-range",t.period],
      [".ui-toolbar-presets",t.presets], [".ui-toolbar-select:not(.ui-toolbar-select--long)",t.select],
      [".ui-toolbar-select--long",t.long], [".ui-filter-multi",t.person,Infinity], [".ui-export-button",t.export],
    ]) {
      for (const el of allVisible(".ui-desktop-toolbar " + selector)) {
        const box = el.closest(".ui-desktop-toolbar");
        const style = getComputedStyle(box);
        const limit = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const width = el.getBoundingClientRect().width;
        counts.widths++;
        if (width < Math.min(limit,min) - tolerance || width > Math.min(limit,max) + tolerance) {
          record("render-width",el,round(width),[Math.min(min,limit),Math.min(max,limit)],box);
        }
        const shell = el.querySelector(".ant-input-group,.ant-select-selector") ?? el;
        if (el.matches(".ui-toolbar-presets")) continue;
        const css = getComputedStyle(shell);
        counts.radii++;
        const corners = ["TopLeft","TopRight","BottomLeft","BottomRight"].map(k => css["border" + k + "Radius"]);
        if (corners.some(v => !v.endsWith("px") || Math.abs(parseFloat(v) - standard.toolbarRadius) > standard.tolerance.type)) {
          record("render-radius",shell,corners,standard.toolbarRadius,el);
        }
      }
    }
  }
  for (const [selector, role] of standard.layouts) {
    coverage[role] = 0;
    for (const el of document.querySelectorAll(role === "filter" ? selector + ", .ui-h5-list-query" : selector)) {
      if (!visible(el) || !el.clientWidth) continue;
      const css = getComputedStyle(el);
      if (!/flex|grid/.test(css.display)) continue;
      coverage[role]++;
      const children = [...el.children].filter(flow);
      const joined = role === "stat" && joinedStats(el);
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
      // aria-hidden 只影响读屏树，可见的列标题仍占用布局空间。
      if (!child.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      const style = getComputedStyle(child);
      if (["absolute", "fixed"].includes(style.position)) continue;
      const rect = child.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      // 允许独立滚动区域的内容超宽，但滚动容器本身仍受外层约束。
      if (!scrollable && (rect.left < left - tolerance || rect.right > right + tolerance)) {
        record("container-overflow", child, [round(rect.left), round(rect.right)], [round(left), round(right)], el);
      }
      if (!stack) continue;
      // 吸底操作栏的视觉位置随滚动改变。仅测流内间距时取消吸附，命中检查仍用实际位置。
      let layout = rect;
      if (style.position === "sticky") {
        const before = child.getAttribute("style");
        try {
          child.style.setProperty("inset-block", "auto", "important");
          layout = child.getBoundingClientRect();
        } finally {
          if (before === null) child.removeAttribute("style");
          else child.setAttribute("style", before);
        }
      }
      if (previous) {
        counts.pairs++;
        const actual = layout.top - previous.bottom - previous.autoEnd - autoMargin(child, "margin-top");
        const gap = parseFloat(css.rowGap) || 0;
        if (actual < -tolerance) record("stack-overlap", child, round(actual), 0, el);
        else if (Math.abs(actual - gap) > tolerance) record("stack-spacing", child, round(actual), gap, el);
      }
      previous = { bottom: layout.bottom, autoEnd: autoMargin(child, "margin-bottom") };
    }
  }

  function clippedByAncestor(el, rect) {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const css = getComputedStyle(p);
      const clips = value => value === "hidden" || value === "clip";
      if (!clips(css.overflowX) && !clips(css.overflowY)) continue;
      const b = p.getBoundingClientRect();
      if (clips(css.overflowX) && (rect.left < b.left - tolerance || rect.right > b.right + tolerance) ||
          clips(css.overflowY) && (rect.top < b.top - tolerance || rect.bottom > b.bottom + tolerance)) return p;
    }
  }
  const layerSelector = '.ant-modal, .ant-drawer-content-wrapper, [role="dialog"], [role="alertdialog"], dialog[open]';
  const dialogs = allVisible(layerSelector);
  const popupSelector = '[role="listbox"],[role="menu"],[role="tooltip"],.ant-select-dropdown,.ant-picker-dropdown,.ant-popover,.ant-dropdown,.ant-tooltip,[popover]:popover-open';
  // 菜单栏也可能是页面导航。仅检验独立浮层以及有列表语义的弹出区域。
  const popups = allVisible(popupSelector).filter(el => !el.matches('[role="menu"]') ||
    !el.closest("nav") || ["fixed","absolute"].includes(getComputedStyle(el).position));
  const overlays = [...new Set([...dialogs, ...popups])];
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
    const z = el => Number(getComputedStyle(el).zIndex) || 0;
    if (z(a) !== z(b)) return z(a) > z(b) ? a : b;
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? b : a;
  }
  for (const el of overlays) {
    counts.overlays++;
    const r = el.getBoundingClientRect();
    if (r.left < -tolerance || r.top < -tolerance || r.right > width + tolerance || r.bottom > height + tolerance) {
      record("overlay-bounds", el, bounds(r), [0, 0, width, height]);
    } else {
      const cut = clippedByAncestor(el,r);
      if (cut) record("overlay-clipped",el,bounds(r),bounds(cut.getBoundingClientRect()),cut);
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
        if (!clipping(el,next) && obstruction(el,next) === null) return true;
      }
      return false;
    } finally {
      for (const [p, top, left] of moved.reverse()) p.scrollTo({ top, left, behavior: "instant" });
    }
  }

  // 边缘探针位于中轴上，避开圆角。嵌套链接和输入框的附属控件有各自的命中区域。
  function obstruction(el, r) {
    for (const [u,v] of [[.5,.5],[.15,.5],[.85,.5],[.5,.15],[.5,.85]]) {
      const hit = document.elementFromPoint(r.left + r.width*u,r.top + r.height*v);
      if (hitControl(el,hit)) continue;
      // 整行展开区或关联摘要内的独立操作也会单独测量。普通相邻按钮不能替对方通过命中检查。
      const action = hit?.closest("a[href],button,[role=button]");
      if ((u !== .5 || v !== .5) && action && el.parentElement?.contains(action)) {
        const linked = (el.getAttribute("aria-describedby") || "").split(/\s+/)
          .some(id => id && document.getElementById(id)?.contains(action));
        const inner = action.getBoundingClientRect();
        if ((linked || el.hasAttribute("aria-expanded")) && inner.left >= r.left - tolerance && inner.top >= r.top - tolerance &&
            inner.right <= r.right + tolerance && inner.bottom <= r.bottom + tolerance && inner.width < r.width / 2) continue;
      }
      return hit ?? false;
    }
    return null;
  }
  // 模态窗口阻断背景。非模态窗口只跳过被上层完整覆盖的部分，边缘相交时继续检查。
  const modal = el => el.matches('[aria-modal="true"],:modal') || el.querySelector('[aria-modal="true"]');
  const covers = (outer,inner) => outer.left <= inner.left && outer.right >= inner.right &&
    outer.top <= inner.top && outer.bottom >= inner.bottom;
  const front = dialogs.filter(a => !dialogs.some(b => {
    if (a === b || b.contains(a)) return false;
    return (modal(b) || covers(b.getBoundingClientRect(),a.getBoundingClientRect())) && above(a,b) === b;
  }));
  const scopes = front.some(modal) ? [...front, ...popups] : [document];
  const controls = standard.interactive;
  for (const el of new Set(scopes.flatMap(scope => [...scope.querySelectorAll(controls)]))) {
    if (el.matches(':disabled,[aria-disabled="true"],[type="hidden"]') || el.closest("[hidden],[inert]")) continue;
    if (!visible(el)) {
      // 输入代理由可见复合控件提供反馈；独立透明按钮仍会占用点击或 Tab 顺序。
      if (el.matches("button,a[href],[role=button]") && el.tabIndex >= 0 && el.checkVisibility({checkVisibilityCSS:true})
        && el.offsetWidth && el.offsetHeight && !el.closest('[aria-hidden="true"]')) record("action-invisible",el,0,"可见控件");
      continue;
    }
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!r.width || !r.height) continue;
    const owner = el.closest(layerSelector);
    if (!owner && front.some(other => !other.contains(el) && covers(other.getBoundingClientRect(),r) &&
        other.contains(document.elementFromPoint(x,y)))) continue;
    if (owner && front.some(other => !other.contains(el) && covers(other.getBoundingClientRect(),r) && above(owner,other) === other)) continue;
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
    const hit = obstruction(el,r);
    if (hit === null) continue;
    if (reachableAfterScroll(el)) counts.revealed++;
    else record("action-covered", el, hit ? describe(hit) : null, "中心与四侧命中可操作区域");
  }
  return { checked: counts.viewport + counts.containers + counts.pairs + counts.overlays + counts.actions
    + counts.images + counts.padding + counts.fonts + counts.heights + counts.widths + counts.radii + counts.gaps, counts, coverage, inventory, instanceIds, required, pendingTabs, pendingLinks, violations };
}
