import ts from "typescript";
import { CONFIRM_BUTTON_OWNER, CONFIRM_API_OWNER } from "./guard_owners.mjs";
import { rules } from "./guard_rules.mjs";
import { literal, properties } from "./guard_syntax.mjs";

const replacements = new Map([
  ["Statistic", ["no-antd-statistic", "统计使用 StatCard / StatRow"]],
  ["Tag", ["no-antd-tag", "状态使用 StatusTag，可清除的筛选使用 ListFilterTag"]],
  ["Button", ["no-raw-button", "写操作使用 PermissionButton，查看和重试使用 LocalActionButton"]],
  ["Table", ["no-raw-table", "列表使用 DataTable"]],
]);
const registration = /\b(?:registration-design-summary|registration-summary|registration-history-title|registration-actions|business-registration-section__title)\b/;

function isCount(node) {
  if (!node) return false;
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return isCount(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return isCount(node.left);
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === "count";
  const name = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isIdentifier(node) ? node.text : "";
  return /^(?:length|count)$|(?:_count|Count)$/.test(name);
}

function checkCount(attrs, node, report) {
  if (!attrs.has("amount") || literal(attrs.get("kind")) === "count") return;
  const label = literal(attrs.get("label"));
  // 用数值来源和计数单位识别，状态名称本身不能区分金额与数量。
  if (isCount(attrs.get("amount")) || (label && /(?:数量|总量|总数|笔数|单数|人数|期数|户数|号数|合约数|订单数)$/.test(label))) {
    report("count-kind", node, (label ?? "数值来源") + ' 是计数，请显式设置 kind: "count"');
  }
}

// 共享下拉仅允许透传调用方样式并覆盖工具栏计算出的宽度。
function isToolbarWidth(expr) {
  if (!expr || !ts.isConditionalExpression(expr) || !ts.isObjectLiteralExpression(expr.whenTrue)) return false;
  const [base, width, ...extra] = expr.whenTrue.properties;
  return ts.isIdentifier(expr.whenFalse) && base && ts.isSpreadAssignment(base)
    && base.expression.getText() === expr.whenFalse.text && !extra.length
    && width && ts.isPropertyAssignment(width) && width.name.text === "width"
    && ts.isPropertyAccessExpression(width.initializer) && width.initializer.name.text === "width"
    && width.initializer.expression.getText() === expr.condition.getText();
}

// 每个键分别核对条件和调用，排除否定分支、无关字面量及仅阻止默认事件的处理。
function keyboardActivation(fields, implementation) {
  const keys = new Set();
  for (const name of ["onKeyDown","onKeyUp"]) {
    const ref = fields.get(name);
    if (!ref) continue;
    const handler = ts.isFunctionLike(ref) ? ref : implementation?.(ref);
    if (!handler?.body) continue;
    const param = handler.parameters[0]?.name;
    if (!param) continue;
    const eventKey = expr => ts.isPropertyAccessExpression(expr) && ts.isIdentifier(param)
      && expr.expression.getText() === param.text && ["key","code","which","keyCode"].includes(expr.name.text);
    function keyOf(node) {
      if (!(ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))) return;
      if (["Enter","NumpadEnter","13"].includes(node.text)) return "Enter";
      if ([" ","Space","Spacebar","32"].includes(node.text)) return "Space";
    }
    function matches(expr, key, positive=true) {
      if (ts.isParenthesizedExpression(expr)) return matches(expr.expression,key,positive);
      if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken)
        return matches(expr.operand,key,!positive);
      if (!ts.isBinaryExpression(expr)) return false;
      const {left,right,operatorToken:{kind}} = expr;
      if (kind === (positive ? ts.SyntaxKind.BarBarToken : ts.SyntaxKind.AmpersandAmpersandToken))
        return matches(left,key,positive) || matches(right,key,positive);
      const ops = positive ? [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.EqualsEqualsToken]
        : [ts.SyntaxKind.ExclamationEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsToken];
      return ops.includes(kind) && ((eventKey(left) && keyOf(right) === key) || (eventKey(right) && keyOf(left) === key));
    }
    function inspect(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && !/^(?:console\.|.*\.(?:preventDefault|stopPropagation|stopImmediatePropagation)$)/.test(node.expression.getText())) {
        for (let n=node; n && n!==handler; n=n.parent) {
          const p=n.parent;
          const condition = ts.isIfStatement(p) && p.thenStatement===n ? p.expression :
            ts.isBinaryExpression(p) && p.right===n && p.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ? p.left :
            ts.isConditionalExpression(p) && p.whenTrue===n ? p.condition : null;
          for (const key of ["Enter","Space"]) if (condition && matches(condition,key)) keys.add(key);
        }
      }
      ts.forEachChild(node,inspect);
    }
    inspect(handler.body);
  }
  return keys.size === 2;
}

// 只检查可见的独立等待文案，不把说明、按钮、无障碍名称或已有图标的组合视为占位。
const loadingText = /^(?:正在(?:加载|读取|打开|准备|连接)[^，。！？；：\n]*?(?:，请稍候)?|加载中)(?:…+|\.{3})?$/;
function bareLoading(node, script, seen = new Set()) {
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (ts.isJsxText(node)) return loadingText.test(node.text.trim());
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node))
    return bareLoading(node.expression, script, seen);
  if (ts.isIdentifier(node)) return bareLoading(script.initializer(node), script, seen);
  if (ts.isConditionalExpression(node))
    return bareLoading(node.whenTrue, script, seen) || bareLoading(node.whenFalse, script, seen);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return bareLoading(node.right, script, seen);
  return loadingText.test(literal(node)?.trim() ?? "");
}

function checkLoading(script, { node, element, raw, attrs }) {
  const warn = target => script.report("loading-feedback", target,
    "页面或详情使用 PageLoading / DetailLoading，列表首次加载使用骨架屏");
  for (const key of ["fallback", "loadingContent"]) {
    const value = attrs.get(key);
    if (value && bareLoading(value, script)) warn(value);
  }
  if (!ts.isJsxElement(element) || /Button$|^button$/.test(raw)
      || literal(attrs.get("className"))?.split(/\s+/).includes("ui-visually-hidden")) return;
  checkLoadingChildren(script, element, () => warn(node));
}

function checkLoadingChildren(script, element, warn) {
  const children = element.children.filter(child => !(ts.isJsxText(child) && !child.text.trim())
    && !(ts.isJsxExpression(child) && !child.expression));
  for (const child of children) {
    if (children.length > 1 && !(ts.isJsxExpression(child) && child.expression
        && ts.isBinaryExpression(child.expression) && child.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) continue;
    if (bareLoading(child, script)) warn(child);
  }
}

export function checkComponents(script, page) {
  const { file, elements, objects, imports, report, strings, expandedStyles } = script;
  if (file === "src/main.tsx") {
    const legacy = strings.find(n => n.text.endsWith("responsive-overrides.css")
      && (ts.isImportDeclaration(n.parent) || (ts.isCallExpression(n.parent)
        && n.parent.expression.kind === ts.SyntaxKind.ImportKeyword)));
    if (legacy) report("responsive-fallback", legacy, "将响应式兼容样式归并到正式样式");
  }
  for (const call of script.calls) {
    const origin = script.origin(call.expression);
    if (["antd.Modal.confirm","antd.Modal.useModal().0.confirm","window.confirm","globalThis.window.confirm","globalThis.confirm","confirm"].includes(origin)
        || (origin === "antd.App.useApp().modal.confirm" && file !== CONFIRM_API_OWNER)) {
      report("shared-confirm",call,"确认操作使用 ConfirmButton、ConfirmDialog 或共享 appConfirm");
    }
  }
  if (!file.endsWith(".tsx")) return;
  const modal = "使用 BusinessRegistrationModal、BusinessActionModal、FeatureModal 或 ConfirmDialog";
  const select = "从 shared/ui 引用 Select，保留共用下拉行为";
  for (const { name, from, node } of imports.values()) {
    if (from !== "antd") continue;
    if (name === "Modal" && !rules["shared-modal"].owners.has(file)) report("shared-modal", node, modal);
    if (name === "Select" && file !== rules["no-raw-select"].owners) report("no-raw-select", node, select);
  }
  for (const element of elements) checkLoading(script, element);
  for (const fragment of script.fragments) checkLoadingChildren(script, fragment, child =>
    script.report("loading-feedback", child, "加载时使用居中转圈或列表骨架屏"));
  const components = new Map(elements.map(el => [el.node, el.name]));
  for (const { name, node, attrs, namespace, foreign } of elements) {
    for (const attr of expandedStyles(node)) report("no-inline-style", attr, "展开属性中的样式请迁移到共享 CSS 和设计令牌");
    for (const attr of node.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || !["style", "styles"].includes(attr.name.text)) continue;
      if (file === rules["no-inline-style"].owners && name === "Select" && attr.name.text === "style"
        && isToolbarWidth(attr.initializer?.expression)) continue;
      report("no-inline-style", attr, "样式迁移到共享 CSS 和设计令牌");
    }
    if (!foreign && name === "Popconfirm" && file !== CONFIRM_BUTTON_OWNER)
      report("shared-confirm", node, "确认操作使用 ConfirmButton，丢弃编辑内容使用 ConfirmDialog");
    if (namespace && name === "Modal" && !rules["shared-modal"].owners.has(file)) report("shared-modal", node, modal);
    if (namespace && name === "Select" && file !== rules["no-raw-select"].owners) report("no-raw-select", node, select);
    if (file.startsWith("src/") && !file.startsWith("src/shared/ui/modals/") && registration.test(literal(attrs.get("className")) ?? "")) {
      report("registration-template", node, "使用 RegistrationSummary、RegistrationHistoryTitle、RegistrationActions 或 BusinessRegistrationSection");
    }
    if (!foreign && name === "Input.Search" && file.startsWith("src/") && file !== rules["pc-toolbar-search"].owners) {
      report("pc-toolbar-search", node, "列表搜索使用 shared/ui/filters/SearchInput");
    }
    if (!foreign && name === "DatePicker" && file !== rules["shared-date"].owners) report("shared-date", node, "单日期输入使用 DateField");
    if (name === "BusinessRegistrationForm" && file !== rules["shared-registration"].owners
      && ts.findAncestor(node, n => ts.isJsxElement(n) && components.get(n.openingElement) === "BusinessActionModal")) {
      report("shared-registration", node, "登记表弹窗使用 BusinessRegistrationModal");
    }
    if (page && (name === "button" || name === "input")) {
      const form = ts.findAncestor(node, n => ts.isJsxElement(n) &&
        ["form","Form","FixedForm","BusinessRegistrationForm","BusinessRegistrationModal"].includes(components.get(n.openingElement)));
      const submits = script.attributeVariants(node, ["form","type"]).some(attrs => {
        const type = attrs.get("type")?.toLowerCase();
        return type === "submit" || (name === "input" && type === "image") ||
          (name === "button" && (form || attrs.has("form")) && !["button","reset"].includes(type));
      });
      if (submits) {
        report("no-raw-button", node, replacements.get("Button")[1]);
      }
    }
    if (!["button","input"].includes(name) &&
        script.attributeVariants(node, ["role","onClick","onKeyDown","onKeyUp"]).some(fields =>
          fields.get("role") === "button" && fields.has("onClick") && !keyboardActivation(fields,script.implementation))) {
      report("keyboard-button", node, "请使用原生按钮或同时实现 Enter 和空格键激活");
    }
    if (page && name === "StatCard") checkCount(attrs, node, report);
  }
  if (!page) return;
  for (const node of objects) {
    const attrs = properties(node.properties);
    if (attrs.has("amount") && (attrs.has("label") || ts.findAncestor(node, n =>
      ts.isJsxExpression(n) && ts.isJsxAttribute(n.parent) && n.parent.name.text === "items"
      && components.get(n.parent.parent.parent) === "StatRow"))) checkCount(attrs, node, report);
  }
  for (const { name, node, foreign } of elements) {
    if (foreign) continue;
    const rule = replacements.get(name);
    if (rule) report(rule[0], node, rule[1]);
  }
}
