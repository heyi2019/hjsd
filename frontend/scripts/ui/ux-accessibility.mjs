// Playwright 在页面上下文独立运行，巡检和反例测试复用同一实现。
export function inspectContrast() {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(s => parseFloat(s.trim()));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({r,g,b}) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); };
    return 0.2126*f(r) + 0.7152*f(g) + 0.0722*f(b);
  };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1,l2), lo = Math.min(l1,l2); return (hi+0.05)/(lo+0.05); };
  const over = (fg, bg) => ({ r: fg.r*fg.a + bg.r*(1-fg.a), g: fg.g*fg.a + bg.g*(1-fg.a), b: fg.b*fg.a + bg.b*(1-fg.a), a: 1 });
  // 从底色向前合成半透明背景，检查渐变的所有可解析停点，保留最不利的对比度。
  function backgrounds(el) {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      const color = parse(css.backgroundColor);
      // 背景第一层在最上方。透明装饰不能把下方的不透明底色替换为页面白底。
      const layersHere = css.backgroundImage.split(/,(?=\s*(?:[\w-]+-gradient|url)\()/);
      for (const layer of layersHere) {
        if (!layer.includes("gradient(")) continue;
        const stops = [...layer.matchAll(/rgba?\([^)]+\)/g)].map(m => parse(m[0])).filter(Boolean);
        if (stops.length) layers.push({ stops });
      }
      if (color?.a) layers.push({ color, stops: [] });
      if (color?.a === 1) break;
    }
    let options = [{r:255,g:255,b:255,a:1}];
    for (const {color, stops} of layers.reverse()) {
      if (color?.a) options = options.map(bg => over(color, bg));
      if (stops.length) {
        const next = stops.every(stop => stop.a === 1) ? stops : options.flatMap(bg => stops.map(stop => over(stop, bg)));
        options = [...new Map(next.map(c => [[c.r,c.g,c.b].map(Math.round).join(","), c])).values()];
      }
    }
    return options;
  }
  const out = [];
  let scanned = 0;
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const cs = getComputedStyle(el);
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own) continue;
    scanned++;
    const fg = parse(cs.color); if (!fg) continue;
    const contrast = bg => ratio(fg.a < 1 ? over(fg, bg) : fg, bg);
    const bg = backgrounds(el).reduce((a, b) => contrast(a) < contrast(b) ? a : b);
    const r = contrast(bg);
    const fs = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = fs >= 24 || (fs >= 18.66 && weight >= 700);
    const need = large ? 3.0 : 4.5;
    if (r < need) {
      out.push({ text: own.slice(0, 40), tag: el.tagName.toLowerCase(),
        cls: (el.className && el.className.toString ? el.className.toString() : '').slice(0, 70),
        color: cs.color, bgColor: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
        fontSize: fs, fontWeight: weight, ratio: Math.round(r * 100) / 100, need });
    }
  }
  return { scanned, fails: out };
}

export function inspectAccessibility() {
  const res = { tinyTargets: [], spacedTargets: [], missingName: [], imgNoAlt: 0, headingCount: 0, h1: 0, tiny: [] };
  const targets = [];
  // 纯图标按钮可从可见子节点取得名称。隐藏的装饰图标不能为按钮命名。
  function contentName(node) {
    return Array.from(node.childNodes, child => {
      if (child.nodeType === Node.TEXT_NODE) return child.textContent;
      if (!(child instanceof Element) || child.matches('[aria-hidden="true"], [hidden], [inert]')) return "";
      const style = getComputedStyle(child);
      if (style.display === "none" || style.visibility === "hidden") return "";
      return child.getAttribute("aria-label")?.trim() || child.getAttribute("alt") || contentName(child);
    }).join(" ").trim();
  }
  const interactive = 'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="combobox"], [role="tab"]';
  for (const el of document.querySelectorAll("body *")) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const text = (el.textContent || "").trim();
    if (el.matches(interactive) && !el.closest("[inert]")) {
      const labelled = (el.getAttribute("aria-labelledby") || "").split(/\s+/)
        .map(id => id && document.getElementById(id)?.textContent).join(" ").trim();
      const name = labelled || el.getAttribute("aria-label") || Array.from(el.labels ?? [], l => l.textContent).join(" ").trim()
        || contentName(el) || el.getAttribute("title") || el.getAttribute("placeholder");
      if (!name) res.missingName.push(el.localName + "." + [...el.classList].slice(0, 2).join("."));
      if (!el.matches(':disabled, [aria-disabled="true"]') && getComputedStyle(el).pointerEvents !== "none") {
        targets.push({ el, name, r, x: r.left + r.width / 2, y: r.top + r.height / 2, small: r.width < 24 || r.height < 24 });
      }
    }
    if (el.tagName === "IMG" && !el.hasAttribute("alt")) res.imgNoAlt++;
    if (/^H[1-6]$/.test(el.tagName)) { res.headingCount++; if (el.tagName === "H1") res.h1++; }
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs && fs < 11.9 && text) res.tiny.push({ text: text.slice(0, 24), fontSize: fs });
  }
  // 小目标以中心直径 24px 的圆测距，另一小目标也使用中心圆。保留间距足够的记录，便于复核。
  for (const target of targets) {
    if (!target.small) continue;
    const { el, name, r, x, y } = target;
    const crowded = targets.some(other => {
      if (other === target) return false;
      if (other.small && Math.hypot(x - other.x, y - other.y) < 24) return true;
      const { left, right, top, bottom } = other.r;
      return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)) < 12;
    });
    const bucket = crowded ? res.tinyTargets : res.spacedTargets;
    bucket.push({ tag: el.localName, text: (name || "").slice(0, 24), w: r.width, h: r.height });
  }
  return res;
}

// 在 Tab 前保存视觉状态，避免 blur / focus 的业务副作用。
export function captureFocusStyles() {
  const styles = window.__uiFocusStyles = new WeakMap();
  for (const node of document.querySelectorAll("body *")) {
    const css = getComputedStyle(node);
    styles.set(node, { outline: css.outline, shadow: css.boxShadow, border: css.borderColor, background: css.backgroundColor, image: css.backgroundImage });
  }
}

export function inspectFocus() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const visible = node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
  // 透明输入代理仍参加 Tab 巡检，只有可见的祖先焦点反馈才能代表它。
  let ring = null;
  for (let node = el, depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    if (!visible(node)) continue;
    const style = getComputedStyle(node);
    const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0
      && style.outlineColor !== "rgba(0, 0, 0, 0)";
    const before = window.__uiFocusStyles?.get(node);
    if ((outline && before?.outline !== style.outline) ||
        (before && ((style.boxShadow !== "none" && before.shadow !== style.boxShadow) ||
        (node === el && (before.background !== style.backgroundColor || before.image !== style.backgroundImage)) ||
        (parseFloat(style.borderWidth) > 0 && before.border !== style.borderColor)))) {
      ring = node;
      break;
    }
  }
  const css = getComputedStyle(el);
  return {
    tag: el.localName, text: (el.textContent || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").trim().slice(0, 24),
    visible: visible(el) || Boolean(ring), opacity: css.opacity, outline: css.outlineStyle,
    boxShadow: css.boxShadow !== "none", focusRing: Boolean(ring), ringOwner: ring?.localName,
  };
}
