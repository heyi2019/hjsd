/** PC 设计规范。只检查 src 中实际声明，跳过注释和 H5 独立样式。 */
import { exemptSize } from "./guard_exceptions.mjs";

const center = "src/shared/styles/ui-components/desktop-center.css";
const typography = "src/shared/styles/typography.css";

const toolbar = "src/shared/ui/toolbar/DesktopToolbar.css";

// 只检查布局容器，避免限制筛选项内部的箭头、文字和图标间距。
function checkToolbar(file, css, fail) {
  const required = new Set(["gap", "flex", "actions"]);
  css.walkRules(rule => {
    const selector = rule.selector;
    const group = /\.ui-toolbar-tools\b/.test(selector) && !/\.ui-toolbar-tools\s+[.>]/.test(selector);
    const row = rule.selectors.some(s => /\.(ledger-categories|ui-desktop-toolbar|ui-filter-bar)$/.test(s));
    if (!group && !row) return;
    const shared = file === toolbar && selector === ".ui-desktop-toolbar .ui-toolbar-tools";
    rule.walkDecls(decl => {
      const { prop, value } = decl;
      const actions = shared && decl.parent.selector?.replace(/\s/g, "") === "&:not(:has(>.ui-time-order,>.ui-export-button:only-child))";
      if (actions && prop === "margin-inline-start" && value === "auto") {
        required.delete("actions");
        return;
      }
      if (shared && decl.parent === rule && ((prop === "gap" && value === "var(--toolbar-gap)") ||
          (prop === "flex" && value === "0 0 auto"))) required.delete(prop);
      if (decl.parent !== rule && !decl.parent.selector?.startsWith("&:")) return;
      const pushed = /^(margin|margin-left|margin-inline|margin-inline-start)$/.test(prop) && /\bauto\b/.test(value);
      const spread = prop === "justify-content" && /end|space-between|space-around|space-evenly/.test(value);
      const wrap = prop === "flex-wrap" && (row ? value !== "wrap" : value !== "nowrap");
      const gap = /^(gap|column-gap|row-gap)$/.test(prop) && !/^var\(--(toolbar|layout-filter|desk-filter)-gap\)$/.test(value);
      if (pushed || spread || wrap || gap || (row && prop === "display" && value === "grid")) {
        fail("pc-toolbar-layout", file + ":" + decl.source.start.line + " → 筛选间距 10px，时序与导出整组靠左换行，见 §5");
      }
    });
  });
  if (file === toolbar && required.size) {
    fail("pc-toolbar-layout", file + " → 检查工具组间距、整组换行和独立操作靠右规则：" + [...required].join(", "));
  }
}

export function checkDesktopCss(file, css, fail) {
  if (!file.startsWith("src/")) return;
  checkToolbar(file, css, fail);
  css.walkDecls(decl => {
    const location = file + ":" + decl.source.start.line;
    const { prop, value } = decl;
    if (prop.startsWith("--desk-") && file !== center) {
      fail("pc-token-owner", location + " → " + prop + " 仅在 desktop-center.css 定义，页面使用 var() 引用");
    }
    if (/^--desktop-(title|heading|field|caption)-size$/.test(prop) && file !== typography) {
      fail("pc-token-owner", location + " → " + prop + " 仅在 typography.css 定义");
    }
    if (!/^font(-size)?$/i.test(prop)) return;
    if (prop === "font-size" && /var\(\s*--font-(?!size-)/.test(value)) {
      fail("pc-font-token", location + " → font-size 使用长度令牌，完整字体令牌应配合 font 简写");
    }
    // 跨端组件可给仅桌面存在的字号令牌提供手机回退值。
    const size = value.replace(/var\(\s*--desktop-(?:title|heading|field|caption)-size\s*,\s*\d+px\s*\)/g, "var(--size)");
    if (/\dpx\b/i.test(size) && !exemptSize(file, decl)) {
      fail("pc-font-size", location + " → " + prop + ": " + value + " 请复用字号令牌，见 UI 设计规范 §0");
    }
  });
}
