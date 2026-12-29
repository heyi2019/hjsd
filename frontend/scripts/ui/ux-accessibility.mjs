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
  // 渐变背景最亮停点：白字落在渐变上，最不利情形是对「最亮停点」的对比，取亮度最大者。
  const gradLightest = (img) => {
    if (!img || img === 'none') return null;
    const cols = [];
    let m; const re = /rgba?\(([^)]+)\)/g;
    while ((m = re.exec(img))) { const p = m[1].split(',').map(s => parseFloat(s.trim())); cols.push({ r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }); }
    const hx = /#([0-9a-fA-F]{3,8})/g;
    while ((m = hx.exec(img))) { const h = m[1]; const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h.slice(0, 6); cols.push({ r: parseInt(full.slice(0,2),16), g: parseInt(full.slice(2,4),16), b: parseInt(full.slice(4,6),16), a: 1 }); }
    if (!cols.length) return null;
    let best = null, bestL = -1;
    for (const c of cols) { const l = lum(c); if (l > bestL) { bestL = l; best = c; } }
    return best;
  };
  const effBg = (el) => {
    let node = el, acc = null;
    while (node && node !== document.documentElement.parentNode) {
      const cs = getComputedStyle(node);
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) {
        if (c.a >= 1) return acc ? over(acc, c) : c;
        acc = acc ? over(acc, c) : c;
      }
      const g = gradLightest(cs.backgroundImage);
      if (g) return acc ? over(acc, g) : g;  // 渐变背景：以最亮停点作最坏情形判定
      node = node.parentElement;
    }
    const white = { r:255,g:255,b:255,a:1 };
    return acc ? over(acc, white) : white;
  };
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
    const bg = effBg(el);
    const fgc = fg.a < 1 ? over(fg, bg) : fg;
    const r = ratio(fgc, bg);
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
        || text || el.getAttribute("title") || el.getAttribute("placeholder");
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
    if (outline || style.boxShadow !== "none") { ring = node; break; }
  }
  const css = getComputedStyle(el);
  return {
    tag: el.localName, text: (el.textContent || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").trim().slice(0, 24),
    visible: visible(el) || Boolean(ring), opacity: css.opacity, outline: css.outlineStyle,
    boxShadow: css.boxShadow !== "none", focusRing: Boolean(ring), ringOwner: ring?.localName,
  };
}
