/** PC 设计规范。只检查 src 中实际声明，跳过注释和 H5 独立样式。 */
import { exemptSize } from "./guard_exceptions.mjs";

const center = "src/shared/styles/ui-components/desktop-center.css";
const typography = "src/shared/styles/typography.css";

export function checkDesktopCss(file, css, fail) {
  if (!file.startsWith("src/")) return;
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
