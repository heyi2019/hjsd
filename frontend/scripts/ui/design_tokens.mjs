// UI 设计规范 §3、§4。检查从基础尺寸到双端语义令牌，再到共享布局类的引用。
const tokens = "src/shared/styles/tokens.css";
const typography = "src/shared/styles/typography.css";
const mobileTokens = "H5/shared/ui/H5Panels.css";
const spacing = {
  section: ["4", "2"], stat: ["px14", "2"], filter: ["2-half", "2"], field: ["3", "2"], icon: ["1-half", "1"],
};
const base = {
  "font-size": "106.25%",
  "--ui-control-height": "36px", "--ui-control-height-md": "32px", "--ui-control-height-compact": "30px",
  "--ui-control-height-sm": "24px", "--ui-control-height-chip": "24px", "--radius-control": "11px",
  "--space-1": "4px", "--space-1-half": "6px", "--space-2": "8px", "--space-2-half": "10px",
  "--space-3": "12px", "--space-px14": "14px", "--space-4": "16px",
};
const textSizes = {
  "--fs-title-3": 20, "--fs-18": 18, "--fs-callout": 16, "--fs-subheadline": 15,
  "--fs-14": 14, "--fs-footnote": 13, "--fs-caption-1": 12, "--fs-caption-2": 12,
};
const desktop = {
  "--desktop-title-size": "var(--fs-title-3)", "--desktop-heading-size": "var(--fs-callout)",
  "--desktop-caption-size": "var(--fs-footnote)", "--desktop-field-size": "var(--fs-14)",
  "--fs-subheadline": "var(--desktop-field-size)",
};
const layouts = new Map([
  [".ui-stack", "section"], [".ui-stat-row", "stat"], [".ui-filter-bar", "filter"], [".form-cols-2", "field"],
]);

function requireTokens(styles, file, selector, expected, fail) {
  const missing = new Set(Object.keys(expected));
  styles.get(file)?.walkDecls(decl => {
    const { prop, value } = decl;
    if (decl.parent.selector !== selector || !Object.hasOwn(expected, prop)) return;
    const size = expected[prop];
    const font = prop === "font-size" || prop.startsWith("--fs-") || prop.startsWith("--desktop-");
    const id = prop.startsWith("--layout-") ? "layout-gap" : font ? "font-standard" : "size-standard";
    const valid = typeof size === "number" ? /^\d*\.?\d+rem$/.test(value) && Math.abs(parseFloat(value) * 17 - size) < 0.01 : value === size;
    if (!missing.delete(prop) || !valid) {
      fail(id, file, decl.source.start.line, prop + " 须唯一定义为 " + (typeof size === "number" ? size + "px 对应的 rem" : size));
    }
  });
  for (const prop of missing) fail("guard-input", file, 1, "请在 " + selector + " 补齐 " + prop);
}

export function checkDesignTokens(styles, fail) {
  requireTokens(styles, tokens, ":root", { ...base, ...textSizes }, fail);
  requireTokens(styles, typography, ":root", desktop, fail);
  const owners = new Map([[tokens, ":root"], [mobileTokens, ":root[data-h5-period]"]]);
  for (const [file, selector] of owners) {
    const expected = Object.fromEntries(Object.entries(spacing).map(([name, sizes]) =>
      ["--layout-" + name + "-gap", "var(--space-" + sizes[Number(file === mobileTokens)] + ")"]));
    requireTokens(styles, file, selector, expected, fail);
  }
  const missing = new Set(layouts.keys());
  for (const [file, css] of styles) {
    css.walkDecls(decl => {
      const { prop, value, parent } = decl;
      const line = decl.source.start.line;
      if (/^--layout-(section|stat|filter|field|icon)-gap$/.test(prop) && (!owners.has(file) || owners.get(file) !== parent.selector)) {
        fail("layout-gap", file, line, "移除局部覆盖，直接引用 " + prop);
      }
      const root = parent.selectors?.some(s => /^(?:html|:root)(?:[.:][\w-]+|\[[^\]]+\])*$/.test(s));
      const foundation = file === tokens && parent.selector === ":root";
      if (!foundation && ((file !== typography && Object.hasOwn(textSizes, prop)) || (root && prop === "font-size"))) {
        fail("font-standard", file, line, "请移除基础字号 " + prop + " 的覆盖，使用共享排版令牌");
      }
      if (!foundation && Object.hasOwn(base, prop) && prop !== "font-size" && (root || prop.startsWith("--space-"))) {
        fail("size-standard", file, line, "基础尺寸 " + prop + " 由 tokens.css 定义");
      }
      if (!/^(row-|column-)?gap$/.test(prop)) return;
      for (const selector of parent.selectors ?? []) {
        const target = selector.match(/\.(?:ui-stack|form-cols-2|ui-filter-bar|ui-stat-row)(?=(?:\.[\w-]+)*$)/)?.[0];
        if (!target) continue;
        const expected = "var(--layout-" + layouts.get(target) + "-gap)";
        if (value === expected && prop === "gap" && selector === target && parent.parent.type === "root") missing.delete(target);
        // 连续指标、紧凑分组允许取消间距；保留共用底板内部的横向分隔线。
        if (value === expected || value === "0" || (target === ".ui-stat-row" && value === expected + " 0")
          || (target === ".ui-stack" && selector.includes(".ui-stack--compact-heading") && prop === "row-gap" && value === "var(--desk-list-heading-gap)")
          || (target === ".ui-filter-bar" && value === "var(--desk-filter-gap)")
          || (target === ".ui-stat-row" && value === "var(--space-2)" && (file.startsWith("H5/") || parent.parent.name === "media"))) continue;
        fail("layout-gap", file, line, target + " 的 " + prop + " 请使用 " + expected);
      }
    });
  }
  for (const selector of missing) fail("layout-gap", "src/shared/styles", 1, "补齐 " + selector + " 的基础 gap 声明");
}
