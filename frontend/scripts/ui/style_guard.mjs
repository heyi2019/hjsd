import postcss from "postcss";
import { checkDesktopCss } from "./desktop_ui_guard.mjs";
import { checkH5Css } from "./h5_ui_guard.mjs";
import { INLINE_STYLE_ALLOWLIST } from "./guard_exceptions.mjs";

const viewportDefaults = new Map([["--h5-modal-height", "100dvh"], ["--h5-modal-top", "0px"]]);
const animationKeywords = new Set([
  "none", "infinite", "both", "forwards", "backwards", "normal", "reverse",
  "alternate", "alternate-reverse", "paused", "running",
]);

// .ui-stack 已提供 gap，直接子元素再加外边距会造成双倍间距。
function checkStack(css, fail) {
  if (!css) {
    fail("stack-gap", "缺少 src/shared/styles/ui-components.css，无法检查堆叠间距");
    return;
  }
  for (const selector of [".ui-page-header", ".ui-stat-row"]) {
    let found = false;
    css.walkRules(rule => {
      if (!rule.selectors.includes(selector)) return;
      found = true;
      for (const decl of rule.nodes) {
        if (decl.prop === "margin-block-end" && /^(var\(--space-\d|[\d.]+px)/.test(decl.value)) {
          fail("stack-gap", `ui-components.css → ${selector} 带 margin-block-end，会与 .ui-stack 的 gap 叠加成双倍间距`);
        }
      }
    });
    if (!found) fail("stack-gap", `ui-components.css 未找到 ${selector} 声明块，规则 8 覆盖不完整`);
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
  checkStack(styles.get("src/shared/styles/ui-components.css"), fail);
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
