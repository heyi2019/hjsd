import postcss from "postcss";
import { checkDesktopCss } from "./desktop_ui_guard.mjs";
import { checkH5Css } from "./h5_ui_guard.mjs";
import { INLINE_STYLE_ALLOWLIST } from "./guard_exceptions.mjs";

const viewportDefaults = new Map([["--h5-modal-height", "100dvh"], ["--h5-modal-top", "0px"]]);
const animationKeywords = new Set([
  "none", "infinite", "both", "forwards", "backwards", "normal", "reverse",
  "alternate", "alternate-reverse", "paused", "running",
]);

// H5 与 PC 共用布局组件，变量挂在根节点以覆盖挂载到 body 的弹窗。
const spacingTokens = {
  section: ["4", "2"],
  stat: ["px14", "2"],
  filter: ["2-half", "2"],
  field: ["3", "2"],
  icon: ["1-half", "1"],
};

function checkSpacing(styles, fail) {
  for (const [index, file] of ["src/shared/styles/tokens.css", "H5/shared/ui/H5Panels.css"].entries()) {
    const selector = index ? ":root[data-h5-period]" : ":root";
    for (const [name, sizes] of Object.entries(spacingTokens)) {
      const prop = "--layout-" + name + "-gap";
      const expected = "var(--space-" + sizes[index] + ")";
      let found = false;
      styles.get(file)?.walkDecls(prop, decl => {
        if (decl.parent.selector !== selector) return;
        found = true;
        if (decl.value !== expected) fail("layout-gap", file + " → " + prop + " 应使用 " + expected);
      });
      if (!found) fail("layout-gap", file + " → 缺少 " + selector + " 的 " + prop);
    }
  }
  const components = styles.get("src/shared/styles/ui-components.css");
  for (const selector of [".ui-page-header", ".ui-stat-row"]) {
    if (!components?.nodes.some(node => node.type === "rule" && node.selectors.includes(selector))) {
      fail("stack-gap", "ui-components.css 缺少 " + selector + " 的基础样式");
    }
  }
  for (const [file, css] of styles) {
    const mobile = file.startsWith("H5/");
    css.walkDecls(decl => {
      const { prop, value } = decl;
      const location = file + ":" + decl.source.start.line;
      if (mobile && /^(?:(?:row-|column-)?gap|(?:margin|padding)(?:-.*)?)$/.test(prop)
        && /(?:^|[^\w.-])12px\b|var\(\s*--space-3\s*[,)]/.test(value)) {
        fail("h5-spacing", location + " → 手机 12px 间距应改用 var(--space-2)");
      }
      if (!/^margin(?:-block(?:-start|-end)?|-top|-bottom)?$/.test(prop)) return;
      const selectors = decl.parent.selectors ?? [];
      if (!selectors.some(s => /^\.(?:ui-stat-row|ui-page-header|ui-amount-count-summary)$/.test(s)
        || /\.ui-stack\s*>\s*\.(?:ui-stat-row|ui-page-header|ui-amount-count-summary|ant-card)$/.test(s))) return;
      const parts = value.trim().split(/\s+/);
      const vertical = prop === "margin" ? [parts[0], parts[2] ?? parts[0]] : parts;
      if (vertical.some(part => !/^(?:0(?:px)?|auto|unset|initial)$/.test(part))) {
        fail("stack-gap", location + " → 纵向留白由 .ui-stack 的 gap 提供，移除重复外边距");
      }
    });
  }
}

function checkInlineStyles({ sources, views }, fail) {
  for (const file of views) {
    const text = sources.get(file).replace(/\/\*[\s\S]*?\*\//g, "");
    const hits = [...text.matchAll(/<[A-Za-z][^>]*\bstyle\s*=/g)].length;
    const allowance = INLINE_STYLE_ALLOWLIST.get(file);
    if (hits <= (allowance?.max ?? 0)) continue;
    const quota = allowance ? `（豁免上限 ${allowance.max} 处，实有 ${hits} 处）` : "";
    fail("no-inline-style", `${file} → 样式必须迁移到共享 CSS / 设计令牌${quota}`);
  }
}

function checkAnimation(code, location, keyframes, fail) {
  if (!/^\s*animation(?:-name)?\s*:/.test(code) || code.includes("var(")) return;
  const token = code.slice(code.indexOf(":") + 1).trim().split(/[\s,;]+/)[0];
  if (!token || animationKeywords.has(token) || /^[\w-]+\(/.test(token) || /^[-+]?[\d.]+m?s$/.test(token)) return;
  if (!keyframes.has(token)) {
    fail("css-keyframes", `${location} → animation 引用未定义 @keyframes ${token}，动效零报错失效`);
  }
}

export function checkStyles(input, fail) {
  const { sources } = input;
  const styles = new Map();
  const variables = new Set();
  const keyframes = new Set();
  // 共用 PostCSS 解析结果，先收集全局定义，再检查跨文件引用。
  for (const [file, text] of sources) {
    if (!file.endsWith(".css")) continue;
    const css = postcss.parse(text, { from: file });
    styles.set(file, css);
    css.walkDecls(/^--/, decl => variables.add(decl.prop));
    css.walkAtRules("keyframes", rule => keyframes.add(rule.params.trim()));
  }
  checkSpacing(styles, fail);
  checkH5Css(styles, fail);
  const viewport = sources.get("H5/shared/hooks/useH5ModalViewport.ts");
  let legacyAlias = false;
  for (const [file, css] of styles) {
    checkDesktopCss(file, css, fail);
    // 保留注释中的换行，避免后面的错误行号偏移。
    const text = sources.get(file).replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ""));
    if (/@media\s*\(\s*--[\w-]+\s*\)/.test(text)) {
      fail("css-media", `${file} → 自定义媒体查询未配置转换，请使用标准媒体查询`);
    }
    if (/\bviolet\b/i.test(text)) legacyAlias = true;
    text.split("\n").forEach((line, index) => {
      const location = `${file}:${index + 1}`;
      for (const match of line.matchAll(/var\(\s*(--[\w-]+)/g)) {
        const name = match[1];
        if (variables.has(name)) continue;
        // 动态视口属性仍须为缺少 visualViewport 的浏览器提供回退值。
        const fallback = viewportDefaults.get(name);
        if (fallback && viewport.includes(`setProperty("${name}",`)
          && line.slice(match.index + match[0].length).replace(/\s/g, "").startsWith(`,${fallback})`)) continue;
        fail("css-token", `${location} → 引用未定义令牌 var(${name})，该声明会整条静默失效`);
      }
      checkAnimation(line, location, keyframes, fail);
    });
  }
  if (!keyframes.size) fail("css-keyframes", "全项目未找到任何 @keyframes，规则 10 的解析正则可能已失效");
  if (legacyAlias) fail("style-alias", "样式仍保留 violet 旧视觉别名，应统一为品牌语义令牌");
  if (sources.get("src/main.tsx").includes("responsive-overrides.css")) {
    fail("responsive-fallback", "main.tsx 仍加载开发服务器响应式兼容兜底，应归并到正式样式");
  }
  checkInlineStyles(input, fail);
}
