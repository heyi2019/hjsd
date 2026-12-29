import { parse } from "css-tree";
import { base, spacing, textSizes, standard } from "./standards.mjs";
// UI 设计规范 §3、§4。检查从基础尺寸到双端语义令牌，再到共享布局类的引用。
const tokens = "src/shared/styles/tokens.css";
const typography = "src/shared/styles/typography.css";
const mobileTokens = "H5/shared/ui/H5Panels.css";
const desktop = {
  "--desktop-title-size": "var(--fs-title-3)", "--desktop-heading-size": "var(--fs-callout)",
  "--desktop-caption-size": "var(--fs-footnote)", "--desktop-field-size": "var(--fs-14)",
  "--fs-subheadline": "var(--desktop-field-size)",
};
const layouts = new Map(standard.layouts);
// 解析简写时只看顶层 / 之前的字号，保留函数内的除法。流式值要求上下界来自令牌。
export function usesRawFont(decl) {
  const rule = enclosingRule(decl.parent);
  if (decl.prop === "font-size" && rule?.selector === ":root" && decl.value === base["font-size"]) return false;
  if (/^\s*\d*\.?\d+(?:em|rem)\s*$/.test(decl.value) &&
      rule?.selectors?.every(s => /(?:\.anticon(?:-[\w-]+)?|::first-letter|::before)$/.test(s))) return false;
  function raw(nodes) {
    for (const part of nodes) {
      if (part.type === "Operator" && part.value === "/") break;
      if (part.type === "Dimension" || part.type === "Percentage") return true;
      if (part.type !== "Function") continue;
      if (part.name === "clamp") {
        const args = [[]];
        for (const item of part.children) {
          if (item.type === "Operator" && item.value === ",") args.push([]);
          else args.at(-1).push(item);
        }
        const token = items => items.some(i => i.type === "Function" &&
          (i.name === "var" || i.name === "calc")) && !raw(items);
        if (args.length === 3 && token(args[0]) && token(args[2])) continue;
      }
      if (raw(part.children)) return true;
    }
    return false;
  }
  try { return raw(parse(decl.value, {context:"value", parseCustomProperty:true}).children); }
  catch { return true; }
}

// 嵌套的媒体和容器条件不改变声明的目标元素。
export function enclosingRule(node) {
  while (node?.type === "atrule") node = node.parent;
  return node;
}

// 只看当前主体的类。嵌套 & 继承父规则主体，后代、:not 和 :has 内的类不代表当前元素。
export function subjects(selector, ancestor) {
  const parent = enclosingRule(ancestor);
  const names = new Set();
  function read(list) {
    for (const item of list.children) {
      const parts = [...item.children];
      for (const part of parts.reverse()) {
        if (part.type === "Combinator") break;
        if ((part.type === "TypeSelector" && part.name.toLowerCase() === "html") ||
            (part.type === "PseudoClassSelector" && part.name === "root")) names.add(":root");
        if (part.type === "ClassSelector") names.add("." + part.name);
        if (part.type === "NestingSelector" && parent?.selectors) {
          for (const outer of parent.selectors) for (const name of subjects(outer, parent.parent)) names.add(name);
        }
        if (part.type === "PseudoClassSelector" && ["is","where"].includes(part.name)) {
          for (const sub of part.children ?? []) if (sub.type === "SelectorList") read(sub);
        }
      }
    }
  }
  read(parse(selector, { context: "selectorList" }));
  return names;
}

function requireTokens(styles, file, selector, expected, fail) {
  const missing = new Set(Object.keys(expected));
  styles.get(file)?.walkDecls(decl => {
    const { prop, value } = decl;
    if (decl.parent.selector !== selector || !Object.hasOwn(expected, prop)) return;
    const size = expected[prop];
    const font = prop === "font-size" || prop.startsWith("--fs-") || prop.startsWith("--desktop-");
    const id = prop.startsWith("--layout-") ? "layout-gap" : font ? "font-standard" : "size-standard";
    const valid = typeof size === "number" ? /^\d*\.?\d+rem$/.test(value) && Math.abs(parseFloat(value) * (16 * parseFloat(base["font-size"]) / 100) - size) < 0.01 : value === size;
    if (!missing.delete(prop) || !valid) {
      fail(id, file, decl.source.start.line, prop + " 须唯一定义为 " + (typeof size === "number" ? size + "px 对应的 rem" : size));
    }
  });
  for (const prop of missing) fail("guard-input", file, 1, "请在 " + selector + " 补齐 " + prop);
}

export function checkDesignTokens(styles, fail) {
  requireTokens(styles, tokens, ":root", { ...base, ...textSizes }, fail);
  requireTokens(styles, typography, ":root", desktop, fail);
  requireTokens(styles, "src/shared/ui/toolbar/DesktopToolbar.css", ".page-content--desktop, .settings-overlay",
    Object.fromEntries(Object.entries(standard.toolbar).map(([name, width]) => ["--toolbar-" + name, width + "px"])), fail);
  const owners = new Map([[tokens, ":root"], [mobileTokens, ":root[data-h5-period]"]]);
  for (const [file, selector] of owners) {
    const expected = Object.fromEntries(Object.entries(spacing).map(([name, sizes]) =>
      ["--layout-" + name + "-gap", "var(--space-" + sizes[Number(file === mobileTokens)] + ")"]));
    requireTokens(styles, file, selector, expected, fail);
  }
  const missing = new Set(layouts.keys());
  const modal = "src/shared/ui/modals/desktop/DesktopModal.css";
  const { singleMax, tripleMin, fourMin } = standard.columns;
  const limits = ["", "(width>" + singleMax + "px)", "(width>=" + tripleMin + "px)", "(width>=" + fourMin + "px)"];
  let columnCount = 0;
  for (const [file, css] of styles) {
    css.walkDecls(decl => {
      const { prop, value, parent } = decl;
      const line = decl.source.start.line;
      if (/^--layout-(section|stat|filter|field|icon)-gap$/.test(prop) && (!owners.has(file) || owners.get(file) !== parent.selector)) {
        fail("layout-gap", file, line, "移除局部覆盖，直接引用 " + prop);
      }
      let root = false;
      if (/^font(-size)?$/i.test(prop)) {
        const rule = enclosingRule(parent);
        try {
          root = rule?.selectors?.some(s => subjects(s, rule.parent).has(":root"));
        } catch { fail("font-standard", file, line, "无法解析字号选择器"); }
      }
      if (prop === "--available-columns") {
        const condition = parent.name === "container" ? parent.params.replace(/\s/g, "") : "";
        if (file !== modal || condition !== limits[columnCount] || value !== String(columnCount + 1)) {
          fail("size-standard", file, line, "分列按容器宽度依次使用 " + limits.slice(1).join("、"));
        }
        columnCount++;
      }
      const foundation = file === tokens && parent.selector === ":root";
      if (!foundation && ((file !== typography && Object.hasOwn(textSizes, prop)) || root)) {
        fail("font-standard", file, line, "请移除基础字号 " + prop + " 的覆盖，使用共享排版令牌");
      }
      if (!foundation && Object.hasOwn(base, prop) && prop !== "font-size") {
        fail("size-standard", file, line, "基础尺寸 " + prop + " 由 tokens.css 定义");
      }
      if (prop === "--ui-control-size" && !Object.keys(base).some(k => k.startsWith("--ui-control-height") && value === "var(" + k + ")")) {
        fail("size-standard", file, line, "局部尺寸须使用共享高度档位");
      }
      if (!/^(row-|column-)?gap$/.test(prop)) return;
      const rule = enclosingRule(parent);
      for (const selector of rule.selectors ?? []) {
        let classes;
        try { classes = subjects(selector, rule.parent); }
        catch { fail("layout-gap", file, line, "无法解析布局选择器 " + selector); continue; }
        for (const target of classes) {
          if (!layouts.has(target)) continue;
          const expected = "var(--layout-" + layouts.get(target) + "-gap)";
          if (value === expected && prop === "gap" && selector === target && parent === rule && rule.parent.type === "root") missing.delete(target);
          // 连续指标、紧凑分组允许取消间距；保留共用底板内部的横向分隔线。
          const joined = target === ".ui-stat-row" && parent.nodes.some(n => n.prop === "--stat-surface" && n.value === "joined");
          if (value === expected || (joined && (value === "0" || value === expected + " 0"))
            || (target === ".ui-stack" && classes.has(".ui-stack--compact-heading") && prop === "row-gap" && value === "var(--desk-list-heading-gap)")
            || (target === ".ui-filter-bar" && value === "var(--desk-filter-gap)")) continue;
          fail("layout-gap", file, line, target + " 的 " + prop + " 请使用 " + expected);
        }
      }
    });
  }
  if (columnCount !== limits.length) fail("size-standard", modal, 1, "请补齐各档容器分列");
  for (const selector of missing) fail("layout-gap", "src/shared/styles", 1, "补齐 " + selector + " 的基础 gap 声明");
}
