import { usesRawFont } from "./design_tokens.mjs";
import ts from "typescript";
import { literal, parseScript } from "./guard_syntax.mjs";
import { viewport } from "./standards.mjs";
/** H5 独立样式和共享布局的静态检查。实际导航权限、触摸与溢出由界面测试覆盖。 */

const compact = text => text.replace(/\s+/g, "");
const twoColumns = "repeat(2,minmax(0,1fr))";

function requireDeclaration(root, file, selector, prop, expected, fail) {
  let declaration;
  root.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return;
    for (const node of rule.nodes) {
      if (node.type === "decl" && node.prop === prop) declaration = node;
    }
  });
  const value = compact(declaration?.value ?? "");
  if (typeof expected === "string" ? value === expected : expected.test(value)) return;
  fail("h5-layout", file, declaration?.source.start.line ?? 1, `检查 ${selector} 的 ${prop}，须保留 H5 布局`);
}

function checkNavigation(css, file, fail, sources) {
  const media = css.nodes.find(node => node.type === "atrule" && node.name === "media" &&
    node.nodes?.some(rule => rule.type === "rule" && rule.selectors.includes(".sidebar.glass")));
  const conditions = new Set(compact(media?.params ?? "").split(","));
  const required = [
    "(max-width:" + viewport.narrow + "px)",
    "(orientation:landscape)and(pointer:coarse)and(max-height:" + viewport.landscapeHeight + "px)",
    "(orientation:landscape)and(pointer:fine)and(hover:none)and(max-height:" + viewport.landscapeHeight + "px)",
  ];
  const hook = "H5/shared/hooks/useH5Viewport.ts";
  const script = parseScript(hook, sources.get(hook) ?? "", fail);
  const mediaCalls = script.calls.filter(c => ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === "matchMedia");
  const arg = mediaCalls.length === 1 ? mediaCalls[0].arguments[0] : null;
  const query = arg && ts.isIdentifier(arg)
    ? script.declarations.find(d => d.name?.text === arg.text && d.parent.flags & ts.NodeFlags.Const)?.initializer : arg;
  let value = literal(query);
  if (query && ts.isCallExpression(query) && ts.isPropertyAccessExpression(query.expression)
    && query.expression.name.text === "join" && ts.isArrayLiteralExpression(query.expression.expression)
    && literal(query.arguments[0])?.trim() === ",") {
    value = query.expression.expression.elements.map(literal).join(",");
  }
  const actual = compact(value ?? "").split(",");
  if (actual.length !== required.length || required.some(q => !actual.includes(q))) {
    fail("h5-viewport", hook, 1, "运行时断点与共享标准不一致");
  }
  if (!media || conditions.size !== required.length || required.some(query => !conditions.has(query))) {
    fail("h5-viewport", file, 1, "手机导航须覆盖窄窗口和横屏手机，保持与 useH5Viewport 一致");
    return;
  }
  const check = (selector, prop, value) => requireDeclaration(media, file, selector, prop, value, fail);
  check('input:not([type="checkbox"]):not([type="radio"]):not([type="range"])', "font-size", "var(--fs-input-touch)");
  check(".sidebar.glass", "position", "fixed");
  check(".sidebar.glass", "inset-block-end", "0");
  check(".sidebar.glass", "padding", /env\(safe-area-inset-bottom\)/);
  check(".page-content", "padding-bottom", /env\(safe-area-inset-bottom\)/);
  check(".nav-list", "flex-direction", "row");
  check(".sidebar .nav-item", "flex", compact("1 1 0"));
  media.walkDecls("order", decl => {
    if (decl.parent.selector?.includes(".nav-item")) {
      fail("h5-layout", file, decl.source.start.line, `底栏顺序由 mobileNavigation 维护，禁止通过 order 重排`);
    }
  });
}

// 页面仍可安排操作栏位置和宽度，按钮外观、纵排与分行由共享层负责。
function checkRowActionOverrides(css, file, fail) {
  css.walkRules(rule => {
    const selectors = [];
    for (let node = rule; node; node = node.parent) {
      if (node.type === "rule") selectors.unshift(node.selector);
    }
    const path = selectors.join(" ");
    if (!/\.(?:h5-inline-actions|h5-record__(?:actions|controls)|h5-table-actions|ant-list-item-action)\b/.test(path)) return;
    const button = /\.ant-btn\b/.test(path);
    const group = /\.ant-space(?:-item)?\b/.test(path);
    for (const decl of rule.nodes) {
      if (decl.type !== "decl") continue;
      const appearance = /^(?:(?:min-|max-)?height|font(?:-size)?|line-height|color|background(?:-color)?|border(?:-radius|-color)?|box-shadow|padding(?:-.*)?)$/;
      const layout = /^(?:flex(?:-flow|-direction|-wrap|-basis)?|grid-template-columns|(?:row-|column-)?gap)$/;
      if ((button && appearance.test(decl.prop)) || (group && layout.test(decl.prop))) {
        fail("h5-row-actions", file, decl.source.start.line, "行内操作的 " + decl.prop + " 由 H5TableRecord.css 统一维护");
      }
    }
  });
}

export function checkH5Css(files, fail, sources) {
  const responsive = "src/shared/styles/responsive.css";
  const records = "H5/shared/ui/H5TableRecord.css";
  for (const file of [responsive, records]) {
    if (!files.has(file)) fail("h5-layout", file, 1, "缺少 H5 布局文件，迁移时须同步更新检查范围");
  }
  for (const [file, css] of files) {
    if (file !== responsive && !file.startsWith("H5/")) continue;
    if (file === responsive) {
      checkNavigation(css, file, fail, sources);
      continue;
    }
    if (file !== records) checkRowActionOverrides(css, file, fail);
    css.walkDecls(decl => {
      if (/^--desk(?:top)?-/.test(decl.prop) || /var\(\s*--desk(?:top)?-/.test(decl.value)) {
        fail("h5-desktop-token", file, decl.source.start.line, "手机样式不能依赖仅在 PC 定义的令牌");
      }
      if (/^font(-size)?$/i.test(decl.prop) && usesRawFont(decl)) {
        fail("h5-font-size", file, decl.source.start.line, "手机字号请使用共享长度或字体令牌");
      }
      if (decl.prop === "font-size" && /var\(\s*--font-(?!size-)/.test(decl.value)) {
        fail("h5-font-token", file, decl.source.start.line, "font-size 不能引用完整字体简写");
      }
    });
    if (file === records) {
      requireDeclaration(css, file, ".h5-record__fields", "grid-template-columns", twoColumns, fail);
    }
  }
}
