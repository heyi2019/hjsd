import { enclosingRule, subjects } from "./design_tokens.mjs";
/** PC 设计规范。只检查 src 中实际声明，跳过注释和 H5 独立样式。 */

const center = "src/shared/styles/ui-components/desktop-center.css";
const typography = "src/shared/styles/typography.css";

const toolbar = "src/shared/ui/toolbar/DesktopToolbar.css";

// 只检查布局容器，避免限制筛选项内部的箭头、文字和图标间距。
function checkToolbar(file, css, fail) {
  const required = new Set(["gap", "flex", "actions"]);
  css.walkDecls(decl => {
    const { prop, value } = decl;
    if (!/^(margin|margin-left|margin-inline|margin-inline-start|justify-content|flex-wrap|gap|column-gap|row-gap|display|flex)$/.test(prop)) return;
    const rule = enclosingRule(decl.parent);
    if (!rule?.selectors) return;
    const shared = file === toolbar && rule.selector === ".ui-desktop-toolbar .ui-toolbar-tools";
    const classes = new Set();
    for (const selector of rule.selectors) {
      try {
        for (const name of subjects(selector, rule.parent)) classes.add(name);
      } catch {
        fail("pc-toolbar-layout", file, decl.source.start.line, "无法解析工具栏选择器 " + selector);
      }
    }
    const group = classes.has(".ui-toolbar-tools");
    const row = [".ledger-categories", ".ui-desktop-toolbar", ".ui-filter-bar"].some(c => classes.has(c));
    if (!group && !row) return;
    const actions = file === toolbar && rule.parent?.selector === ".ui-desktop-toolbar .ui-toolbar-tools" && decl.parent.selector?.replace(/\s/g, "") === "&:not(:has(>.ui-time-order,>.ui-export-button:only-child))";
    if (actions && prop === "margin-inline-start" && value === "auto") {
      required.delete("actions");
      return;
    }
    if (shared && decl.parent === rule && ((prop === "gap" && value === "var(--layout-filter-gap)") ||
        (prop === "flex" && value === "0 0 auto"))) required.delete(prop);
    const pushed = /^(margin|margin-left|margin-inline|margin-inline-start)$/.test(prop) && /\bauto\b/.test(value);
    const spread = prop === "justify-content" && /end|space-between|space-around|space-evenly/.test(value);
    const wrap = prop === "flex-wrap" && (row ? value !== "wrap" : value !== "nowrap");
    const gap = /^(gap|column-gap|row-gap)$/.test(prop) && !/^var\(--(layout-filter|desk-filter)-gap\)$/.test(value);
    if (pushed || spread || wrap || gap || (row && prop === "display" && value === "grid")) {
      fail("pc-toolbar-layout", file, decl.source.start.line, "筛选间距 10px，时序与导出整组靠左换行");
    }
  });
  if (file === toolbar && required.size) {
    fail("pc-toolbar-layout", file, 1, "检查工具组间距、整组换行和独立操作靠右规则：" + [...required].join(", "));
  }
}

export function checkDesktopCss(file, css, fail) {
  css.walkDecls(/^--toolbar-/, decl => {
    if (file !== toolbar || decl.parent.selector !== ".page-content--desktop, .settings-overlay") {
      fail("pc-token-owner", file, decl.source.start.line, decl.prop + " 由 DesktopToolbar.css 定义");
    }
  });
  if (!file.startsWith("src/")) return;
  checkToolbar(file, css, fail);
  css.walkDecls(decl => {
    const { prop, value } = decl;
    if (prop.startsWith("--desk-") && file !== center) {
      fail("pc-token-owner", file, decl.source.start.line, prop + " 仅在 desktop-center.css 定义，页面使用 var() 引用");
    }
    if (/^--desktop-(title|heading|field|caption)-size$/.test(prop) && file !== typography) {
      fail("pc-token-owner", file, decl.source.start.line, prop + " 仅在 typography.css 定义");
    }
    if (!/^font(-size)?$/i.test(prop)) return;
    if (prop === "font-size" && /var\(\s*--font-(?!size-)/.test(value)) {
      fail("pc-font-token", file, decl.source.start.line, "font-size 使用长度令牌，完整字体令牌应配合 font 简写");
    }
    if (/\dpx\b/i.test(value)) {
      fail("pc-font-size", file, decl.source.start.line, prop + ": " + value + " 请复用字号令牌");
    }
  });
}
