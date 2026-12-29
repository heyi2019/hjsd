import postcss from "postcss";
import { checkDesktopCss } from "./desktop_ui_guard.mjs";
import { checkH5Css } from "./h5_ui_guard.mjs";
import { checkDesignTokens } from "./design_tokens.mjs";

const viewportDefaults = new Map([["--h5-modal-height", "100dvh"], ["--h5-modal-top", "0px"]]);
const animationKeywords = new Set([
  "none", "infinite", "both", "forwards", "backwards", "normal", "reverse",
  "alternate", "alternate-reverse", "paused", "running",
]);

function checkSpacing(styles, fail) {
  checkDesignTokens(styles, fail);
  const components = styles.get("src/shared/styles/ui-components.css");
  for (const selector of [".ui-page-header", ".ui-stat-row"]) {
    if (!components?.nodes.some(node => node.type === "rule" && node.selectors.includes(selector))) {
      fail("stack-gap", "src/shared/styles/ui-components.css", 1, "补齐 " + selector + " 的基础样式");
    }
  }
  for (const [file, css] of styles) {
    const mobile = file.startsWith("H5/");
    css.walkDecls(decl => {
      const { prop, value } = decl;
      if (mobile && /^(?:(?:row-|column-)?gap|(?:margin|padding)(?:-.*)?)$/.test(prop)
        && /(?:^|[^\w.-])12px\b|var\(\s*--space-3\s*[,)]/.test(value)) {
        fail("h5-spacing", file, decl.source.start.line, "手机 12px 间距应改用 var(--space-2)");
      }
      if (!/^margin(?:-block(?:-start|-end)?|-top|-bottom)?$/.test(prop)) return;
      const selectors = decl.parent.selectors ?? [];
      if (!selectors.some(s => /^\.(?:ui-stat-row|ui-page-header|ui-amount-count-summary)$/.test(s)
        || /\.ui-stack\s*>\s*\.(?:ui-stat-row|ui-page-header|ui-amount-count-summary|ant-card)$/.test(s))) return;
      const parts = value.trim().split(/\s+/);
      const vertical = prop === "margin" ? [parts[0], parts[2] ?? parts[0]] : parts;
      if (vertical.some(part => !/^(?:0(?:px)?|auto|unset|initial)$/.test(part))) {
        fail("stack-gap", file, decl.source.start.line, "纵向留白由 .ui-stack 的 gap 提供，移除重复外边距");
      }
    });
  }
}

const cssWide = new Set(["inherit", "initial", "revert", "revert-layer", "unset", "none"]);
const motionKeywords = new Set([...animationKeywords, "linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"]);

function checkAnimation(decl, file, keyframes, fail) {
  for (const animation of postcss.list.comma(decl.value)) {
    const words = postcss.list.space(animation);
    for (const word of words) {
      if (cssWide.has(word) || word.includes("(")) continue;
      if (decl.prop === "animation" && (motionKeywords.has(word) || /^[-+]?(?:\d+\.?\d*|\.\d+)(?:m?s)?$/.test(word))) continue;
      const name = word.replace(/^(['"])(.*)\1$/, "$2");
      if (!keyframes.has(name)) {
        fail("css-keyframes", file, decl.source.start.line, "animation 引用未定义 @keyframes " + name + "，请补齐定义或修正名称");
      }
    }
  }
}

export function checkStyles({ sources }, fail) {
  const styles = new Map(), variables = new Set(), keyframes = new Set();
  for (const [file, text] of sources) {
    if (!file.endsWith(".css")) continue;
    const css = postcss.parse(text, { from: file });
    styles.set(file, css);
    css.walkDecls(/^--/, decl => variables.add(decl.prop));
    css.walkAtRules("keyframes", rule => keyframes.add(rule.params.trim().replace(/^(['"])(.*)\1$/, "$2")));
  }
  checkSpacing(styles, fail);
  checkH5Css(styles, fail, sources);
  const viewport = sources.get("H5/shared/hooks/useH5ModalViewport.ts");
  for (const [file, css] of styles) {
    checkDesktopCss(file, css, fail);
    css.walkAtRules("media", rule => {
      if (/\(\s*--[\w-]+\s*\)/.test(rule.params)) {
        fail("css-media", file, rule.source.start.line, "自定义媒体查询未配置转换，请使用标准媒体查询");
      }
    });
    css.walk(node => {
      const line = node.source.start.line;
      if (node.type === "decl" && /^(animation|animation-name)$/.test(node.prop)) checkAnimation(node, file, keyframes, fail);
      if (node.type === "comment") return;
      const value = (node.value ?? node.params ?? node.selector ?? "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
      if (/\bviolet\b/i.test(value) || /\bviolet\b/i.test(node.prop)) fail("style-alias", file, line, "移除 violet 旧别名，使用品牌语义令牌");
      for (const match of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
        const name = match[1];
        if (variables.has(name)) continue;
        const fallback = viewportDefaults.get(name);
        if (fallback && viewport?.includes('setProperty("' + name + '",')
          && value.slice(match.index + match[0].length).replace(/\s/g, "").startsWith("," + fallback + ")")) continue;
        fail("css-token", file, line, "引用未定义令牌 var(" + name + ")，请改用已定义令牌");
      }
    });
  }
  if (!keyframes.size) fail("css-keyframes", "src/shared/styles", 1, "未找到任何 @keyframes，请核对动效定义");
}
