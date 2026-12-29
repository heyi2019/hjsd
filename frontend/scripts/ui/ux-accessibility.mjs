import { standard } from "./standards.mjs";

// Playwright 在页面上下文独立运行，巡检和反例测试复用同一实现。
export function inspectContrast(collectPixels = false) {
  const parse = (c) => {
    // Chromium 会把 color-mix(in srgb, ...) 的计算值序列化为 color(srgb ...)。
    const srgb = c.match(/^color\(srgb\s+([^\)]+)\)$/);
    if (srgb) {
      const [r, g, b, a = 1] = srgb[1].trim().split(/\s*\/\s*|\s+/).map(Number);
      if (![r,g,b,a].every(Number.isFinite)) return null;
      const byte = x => Math.max(0, Math.min(1, x)) * 255;
      return { r:byte(r), g:byte(g), b:byte(b), a };
    }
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
  // 从文字向外合成前景/背景对。每层的 opacity 应作用于该层连同其子元素的整体。
  function samples(el, fg) {
    const transparent = {r:0,g:0,b:0,a:0};
    const white = {r:255,g:255,b:255,a:1};
    function composite(f, b) {
      const a = f.a + b.a * (1-f.a);
      if (!a) return transparent;
      const mix = key => (f[key]*f.a + b[key]*b.a*(1-f.a))/a;
      return { r:mix("r"), g:mix("g"), b:mix("b"), a };
    }
    let pairs = [[fg, transparent]], reason, gradient = false;
    for (let node = el; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      const opacity = Number(css.opacity);
      if (css.filter !== "none" || css.mixBlendMode !== "normal" || css.backdropFilter !== "none") reason = "滤镜或混合模式";
      if (pairs.some(([,b]) => b.a < 1)) {
        const layers = [];
        for (const pseudo of ["::before","::after"]) {
          const style = getComputedStyle(node,pseudo);
          if (["none","normal"].includes(style.content) || style.display === "none" || Number(style.opacity) === 0) continue;
          if (style.backgroundImage !== "none" || parse(style.backgroundColor)?.a !== 0) reason = "伪元素背景";
        }
        for (const layer of css.backgroundImage.split(/,(?=\s*(?:[\w-]+-gradient|url)\()/)) {
          if (layer === "none") continue;
          const stops = [...layer.matchAll(/(?:rgba?|color|oklch|oklab|lab|lch)\([^)]+\)/g)].map(m => parse(m[0]));
          if (!layer.includes("gradient(") || stops.length < 2 || stops.includes(null)) reason = "图片或未知色彩空间";
          else { gradient = true; layers.push(stops); }
        }
        const color = parse(css.backgroundColor);
        if (!color) reason = "未知背景色";
        else if (color.a) layers.push([color]);
        for (const layer of layers) {
          const next = pairs.flatMap(([a,b]) => layer.map(c => [composite(a,c),composite(b,c)]));
          pairs = [...new Map(next.map(pair => [JSON.stringify(pair), pair])).values()];
          if (pairs.length > 128) return { reason:"渐变组合过多" };
          if (pairs.every(([,b]) => b.a === 1)) break;
        }
      }
      if (opacity < 1) pairs = pairs.map(pair => pair.map(c => ({...c,a:c.a*opacity})));
    }
    return { reason, gradient, pairs: pairs.map(pair => pair.map(c => over(c, white))) };
  }
  const out = [], review = [];
  let scanned = 0;
  for (const el of Array.from(document.querySelectorAll(typeof collectPixels === "string" ? collectPixels + " *" : "body *"))) {
    const cs = getComputedStyle(el);
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const field = el.matches("textarea,input:not([type=hidden],[type=checkbox],[type=radio],[type=range],[type=color],[type=file])");
    const placeholder = field && el.matches(":placeholder-shown") && !!el.placeholder;
    // 不把用户输入、密码或其他表单内容写入巡检报告。
    const content = placeholder ? "占位文字" : field ? (el.value ? "输入内容" : "") : Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (cs.clipPath === "inset(50%)") continue;
    for (const pseudo of ["","::before","::after"]) {
      const inkStyle = pseudo ? getComputedStyle(el,pseudo) : placeholder ? getComputedStyle(el,"::placeholder") : cs;
      if (pseudo && (field || el.closest('.anticon,[data-ui-icon]') ||
          !/^".*[\p{L}\p{N}]/u.test(inkStyle.content) || inkStyle.display === "none" ||
          inkStyle.visibility !== "visible" || !Number(inkStyle.opacity))) continue;
      const own = pseudo ? "生成文字" : el.isContentEditable && content ? "输入内容" : content;
      if (!own) continue;
      scanned++;
      const svg = el instanceof SVGTextContentElement;
      const inkColor = svg ? cs.fill : inkStyle.webkitTextFillColor || inkStyle.color;
      const fg = parse(inkColor);
      if (fg && svg) fg.a *= Number(cs.fillOpacity);
      if (fg && (pseudo || placeholder)) fg.a *= Number(inkStyle.opacity);
      const sample = fg ? samples(el,fg) : {reason:"未知前景色"};
      if (pseudo && (inkStyle.backgroundImage !== "none" || parse(inkStyle.backgroundColor)?.a !== 0 ||
          ["absolute","fixed"].includes(inkStyle.position))) sample.reason = "生成文字独立背景或定位";
      const fs = parseFloat(inkStyle.fontSize);
      const weight = parseInt(inkStyle.fontWeight, 10) || 400;
      const large = fs >= 24 || (fs >= 18.66 && weight >= 700);
      const need = large ? 3.0 : 4.5;
      const [ink,bg] = sample.pairs?.reduce((a,b) => ratio(...a) < ratio(...b) ? a : b) ?? [];
      const r = ink ? ratio(ink,bg) : null;
      // 极端停点都合格也可能在中间色失去对比度。
      if ((svg && collectPixels) || sample.reason || (sample.gradient && (r < need || collectPixels))) {
        const entry = { text:own.slice(0,40), reason:sample.reason ?? "渐变停点需核对落字位置" };
        if (r !== null) entry.ratio = Math.round(r*100)/100;
        review.push(entry);
        if (!collectPixels || !fg || pseudo) continue;
        if (!svg && !(el instanceof HTMLElement)) {
          entry.reason += "（非 HTML 文字）";
          continue;
        }
        let safe = true;
        for (let node = el; node; node = node.parentElement) {
          const css = getComputedStyle(node);
          if (css.mixBlendMode !== "normal" || css.filter !== "none" || Number(css.opacity) !== 1 ||
              css.backgroundClip === "text" || css.clipPath === "inset(50%)") safe = false;
        }
        if (safe) entry.probe = { el, fg, need, field, svg };
        else entry.reason += "（透明度、滤镜或裁切影响取样）";
      } else if (r < need) {
        out.push({ text: own.slice(0, 40), tag: el.tagName.toLowerCase(),
          cls: (el.className && el.className.toString ? el.className.toString() : '').slice(0, 70),
          color: inkColor, bgColor: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
          fontSize: fs, fontWeight: weight, ratio: Math.round(r * 100) / 100, need });
      }
    }
  }
  return { scanned, fails: out, review };
}

// Playwright 会单独序列化页面函数，显式传入与边界守卫相同的控件定义。
export async function measureAccessibility(page, requireMain = false) {
  // 隐藏的焦点边界必须成对包住对话框，且实际按键后双向回到对话框内。
  const verified = [];
  const previous = await page.evaluateHandle(() => document.activeElement);
  try {
    for (const start of await page.locator('[data-sentinel="start"][aria-hidden=true][tabindex="0"]').elementHandles()) {
      const end = await start.evaluateHandle(el => {
        const last = el.parentElement.lastElementChild;
        const empty = node => node.matches("div:empty") && !node.hasAttribute("role") &&
          !node.offsetWidth && !node.offsetHeight;
        return el.nextElementSibling?.querySelector('[role="dialog"]') && empty(el) && empty(last) &&
          last.matches('[data-sentinel="end"][aria-hidden=true][tabindex="0"]') &&
          el.nextElementSibling.nextElementSibling === last ? last : null;
      });
      if (!end.asElement()) { await end.dispose(); await start.dispose(); continue; }
      const movesInside = async (handle,key) => {
        const ready = await handle.evaluate((el,reverse) => {
          const dialog = el.parentElement.querySelector('[role="dialog"]');
          const stops = [...dialog.querySelectorAll("a[href],button,input,textarea,select,[tabindex],summary")].filter(n =>
            n.tabIndex >= 0 && !n.matches(":disabled") && !n.closest('[inert],[aria-hidden=true]') &&
            n.checkVisibility({checkVisibilityCSS:true}) && n.offsetHeight);
          const edge = reverse ? stops[0] : stops.at(-1);
          edge?.focus({preventScroll:true});
          return !!edge && edge === document.activeElement;
        },key==="Shift+Tab");
        if (!ready) return false;
        await page.keyboard.press(key);
        return handle.evaluate(el => {
          const active = document.activeElement;
          return active.offsetHeight > 0 && el.parentElement.contains(active) && !!active.closest('[role="dialog"]') &&
            !active.closest('[aria-hidden=true],[inert]') && active.checkVisibility({checkVisibilityCSS:true,checkOpacity:true});
        });
      };
      if (await movesInside(start,"Shift+Tab") && await movesInside(end,"Tab")) verified.push(start,end);
      else { await start.dispose(); await end.dispose(); }
      await previous.evaluate(el => el?.focus({preventScroll:true}));
    }
    return await page.evaluate(inspectAccessibility, { requireMain, interactive: standard.interactive, verified });
  } finally {
    await Promise.all([...verified,previous].map(handle => handle.dispose()));
  }
}
function inspectAccessibility({requireMain,interactive,verified}) {
  const res = { focusLoops:verified.length / 2, textCount:0, controls:0, images:0, headings: [], tinyTargets: [], spacedTargets: [], missingName: [], hiddenFocusable: [], keyboardUnreachable: [], imgNoAlt: 0, headingCount: 0, h1: 0, tiny: [] };
  const targets = [];
  const page = [...document.querySelectorAll('main,[role="main"]')].some(el =>
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && !el.closest('[aria-hidden="true"],[inert]'));
  if (requireMain && !page) res.headings.push({rule:"page-main"});
  let previous = 0;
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
  // 只承认同组、同角色且可用的焦点入口。组外、嵌套组和隐藏的节点不能代替当前组。
  const members = {tree:'[role=treeitem]', tablist:'[role=tab]', radiogroup:'[role=radio]', listbox:'[role=option]',
    menu:'[role^=menuitem]', menubar:'[role^=menuitem]', toolbar:interactive, grid:'[role=gridcell]'};
  const groupSelector = Object.keys(members).map(role => '[role=' + role + ']').join(",");
  const entries = new WeakMap();
  function managedMember(el) {
    const group = el.closest(groupSelector);
    if (!group) return false;
    const selector = members[group.getAttribute("role")];
    if (!el.matches(selector)) return false;
    if (!entries.has(group)) {
      const enabled = [...group.querySelectorAll(selector)].filter(other => other.closest(groupSelector) === group &&
        !other.matches(':disabled,[aria-disabled=true]') && !other.closest('[inert],[aria-hidden=true]') &&
        other.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}));
      const active = group.getAttribute("aria-activedescendant");
      entries.set(group, {
        roving:enabled.some(other => other.tabIndex >= 0),
        active:group.tabIndex >= 0 && !!active && enabled.includes(document.getElementById(active)),
      });
    }
    const entry = entries.get(group);
    return entry.active || (entry.roving && el.hasAttribute("tabindex"));
  }
  for (const el of document.querySelectorAll("body *")) {
    if (!el.checkVisibility({ checkVisibilityCSS: true }) || el.closest("[inert]")) continue;
    const identity = () => el.localName + "." + [...el.classList].slice(0, 2).join(".");
    const hidden = el.closest('[aria-hidden="true"]');
    if (hidden) {
      // 透明或零尺寸控件仍可能进入 Tab 顺序。
      if (el.tabIndex >= 0 && !el.matches(":disabled") && !verified.includes(el)) res.hiddenFocusable.push(identity());
    }
    if (!el.checkVisibility({ checkOpacity: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const text = el.matches("textarea,input") ? "" : (el.textContent || "").trim();
    if (!hidden && el.matches(interactive)) {
      res.controls++;
      if (el.tabIndex < 0 && !el.matches(':disabled,[aria-disabled="true"]') && !managedMember(el)) {
        res.keyboardUnreachable.push(identity());
      }
      const labelled = (el.getAttribute("aria-labelledby") || "").split(/\s+/)
        .map(id => id && document.getElementById(id)?.textContent).join(" ").trim();
      const name = labelled || el.getAttribute("aria-label")?.trim() || Array.from(el.labels ?? [], l => l.textContent).join(" ").trim()
        || (el.matches('input[type="submit"],input[type="button"],input[type="reset"]') && el.value.trim())
        || (el.matches('input[type="image"]') && el.alt.trim())
        || (!el.matches("textarea,select,input") && contentName(el)) || el.getAttribute("title")?.trim();
      if (!name) res.missingName.push(identity());
      if (!el.matches(':disabled, [aria-disabled="true"]') && getComputedStyle(el).pointerEvents !== "none") {
        targets.push({ el, name, r, x: r.left + r.width / 2, y: r.top + r.height / 2, small: r.width < 24 || r.height < 24 });
      }
    }
    if (!hidden && el.tagName === "IMG") res.images++;
    if (!hidden && el.tagName === "IMG" && !el.hasAttribute("alt")) res.imgNoAlt++;
    if (!hidden && page && el.matches('h1,h2,h3,h4,h5,h6,[role="heading"]') &&
        !el.closest('dialog,[role="dialog"],[role="alertdialog"],[role="presentation"],[role="none"]')) {
      const level = Number(el.getAttribute("aria-level") ?? el.tagName[1]);
      res.headingCount++;
      if (level === 1) res.h1++;
      if (!Number.isInteger(level) || level < 1 || level > previous + 1)
        res.headings.push({rule:"heading-order",element:identity(),previous,level});
      previous = level;
    }
    if (el.closest('.anticon,[data-ui-icon]') || getComputedStyle(el).clipPath === "inset(50%)") continue;
    function measureText(value,style) {
      const scale = el instanceof HTMLElement && el.offsetHeight ? r.height / el.offsetHeight : 1;
      const fontSize = parseFloat(style.fontSize) * (scale < .95 ? scale : 1);
      if (!fontSize || !value) return;
      res.textCount++;
      if (fontSize < 11.9) res.tiny.push({text:value.slice(0,24),fontSize});
    }
    if (el.matches("textarea,input:not([type=hidden],[type=checkbox],[type=radio],[type=range],[type=color],[type=file])")) {
      if (el.matches(":placeholder-shown") && el.placeholder) measureText("占位文字",getComputedStyle(el,"::placeholder"));
      else if (el.value) measureText("输入内容",getComputedStyle(el));
    } else {
      if ([...el.childNodes].some(node => node.nodeType === 3 && node.data.trim())) measureText(el.isContentEditable ? "输入内容" : text,getComputedStyle(el));
      for (const pseudo of ["::before","::after"]) {
        const style = getComputedStyle(el,pseudo);
        if (/^".*[\p{L}\p{N}]/u.test(style.content) && style.display !== "none" &&
            style.visibility === "visible" && Number(style.opacity)) measureText("生成文字",style);
      }
    }
  }
  if (page && res.h1 !== 1) res.headings.push({rule:"page-heading", count:res.h1});
  // 小目标以中心直径 24px 的圆测距，另一小目标也使用中心圆。保留间距足够的记录，便于复核。
  for (const target of targets) {
    if (!target.small) continue;
    const { el, name, r } = target;
    const restore = [];
    let crowded;
    try {
      // 被滚动口或固定栏挡住时，把目标和相邻控件放到同一可达视图再测量。
      if (!el.contains(document.elementFromPoint(target.x, target.y))) {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight) {
            restore.push([p, p.scrollLeft, p.scrollTop]);
          }
        }
        el.scrollIntoView({ block:"center", inline:"center", behavior:"instant" });
      }
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      crowded = targets.some(other => {
        if (other === target) return false;
        const { left, right, top, bottom } = other.el.getBoundingClientRect();
        if (other.small) return Math.hypot(x - (left + right)/2, y - (top + bottom)/2) < 24;
        return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)) < 12;
      });
    } finally {
      for (const [node,left,top] of restore) node.scrollTo({left,top,behavior:"instant"});
    }
    const bucket = crowded ? res.tinyTargets : res.spacedTargets;
    bucket.push({ tag: el.localName, text: el.isContentEditable || el.matches("input,textarea") ? "输入控件" : (name || "").slice(0, 24), w: r.width, h: r.height });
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
  // 浏览器将常规轮廓色序列化为 rgb(a)。沿祖先合成透明底，色彩空间未知时留给截图复核。
  function distinct(node,color,previous) {
    const rgb = value => {
      if (value.startsWith("rgb")) return value.match(/[\d.]+/g).map(Number);
      if (!value.startsWith("color(srgb ")) return null;
      const parts = value.slice(11,-1).trim().split(/\s*\/\s*|\s+/).map(Number);
      return parts.every(Number.isFinite) ? parts.map((v,i) => i < 3 ? Math.max(0,Math.min(1,v))*255 : v) : null;
    };
    const ink = rgb(color);
    if (!ink) return false;
    const blend = (fg,bg) => bg.map((v,i)=>v+(fg[i]-v)*(fg[3] ?? 1));
    let bg = [255,255,255];
    const layers = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const layer = rgb(getComputedStyle(parent).backgroundColor);
      if (!layer) return false;
      layers.unshift(layer);
      if (layer[3] === undefined || layer[3] === 1) break;
    }
    for (const layer of layers) bg = blend(layer,bg);
    const lum = values => values.reduce((sum,v,i) => sum + [0.2126,0.7152,0.0722][i] *
      (v <= 10 ? v/3294.6 : ((v/255+0.055)/1.055)**2.4),0);
    const old = previous && rgb(previous);
    if (previous && !old) return false;
    const a = lum(blend(ink,bg)), b = lum(old ? blend(old,bg) : bg);
    return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05) >= 3;
  }
  let ring = null;
  for (let node = el; node && node !== document.body; node = node.parentElement) {
    if (!visible(node)) continue;
    const style = getComputedStyle(node);
    const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0
      && distinct(node,style.outlineColor);
    const before = window.__uiFocusStyles?.get(node);
    const shadow = before && before.shadow !== style.boxShadow &&
      style.boxShadow.split(/,(?![^()]*\))/).some(layer => {
        const color = layer.match(/(?:rgba?|color)\([^)]+\)/)?.[0];
        return color && !before.shadow.includes(layer.trim()) && distinct(node,color)
          && layer.replace(color,"").match(/-?[\d.]+px/g)?.some(n => parseFloat(n) !== 0);
      });
    if ((outline && before?.outline !== style.outline) ||
        (before && (shadow ||
        (node === el && before.background !== style.backgroundColor && style.backgroundImage === "none"
          && before.image === "none" && distinct(node,style.backgroundColor,before.background)) ||
        (parseFloat(style.borderWidth) > 0 && before.border !== style.borderColor && distinct(node,style.borderTopColor))))) {
      ring = node;
      break;
    }
  }
  const css = getComputedStyle(el);
  const box = (visible(el) ? el : ring ?? el).getBoundingClientRect();
  return {
    outside: box.top >= innerHeight || box.bottom <= 0 || box.left >= innerWidth || box.right <= 0,
    inDialog: !!el.closest('[role="dialog"],[role="alertdialog"],dialog'),
    tag: el.localName, text: el.isContentEditable || el.matches("textarea,input") ? "输入控件" : (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0,24),
    visible: visible(el) || Boolean(ring), opacity: css.opacity, outline: css.outlineStyle,
    boxShadow: css.boxShadow !== "none", focusRing: Boolean(ring), ringOwner: ring?.localName,
  };
}

// 只移动焦点，不按回车或空格。透明代理以实际可见的外框为准。
export async function measureFocusPath(page, {forward=12, reverse=4, modal=false}={}) {
  const samples = [];
  for (let i=0; i<forward+reverse; i++) {
    await page.evaluate(captureFocusStyles);
    await page.keyboard.press(i<forward ? "Tab" : "Shift+Tab");
    await page.evaluate(async () => {
      // 组件在焦点事件后的下一帧更新外框，首批动画完成后还可能启动边框过渡。
      for (let pass=0; pass<2; pass++) {
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const transitions = document.getAnimations().filter(a=>a.playState==="running" &&
          a.playbackRate>0 && a.effect?.getComputedTiming().endTime/a.playbackRate<=1000);
        await Promise.allSettled(transitions.map(a=>a.finished));
      }
    });
    const info = await page.evaluate(inspectFocus);
    if (info) samples.push({...info,step:i+1});
  }
  const failures = samples.filter(s=>!s.visible || !s.focusRing || s.outside || (modal && !s.inDialog));
  return {sampled:samples.length,failed:failures.length,failures,samples};
}
