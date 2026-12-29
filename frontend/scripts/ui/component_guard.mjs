import ts from "typescript";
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
  if (label && (isCount(attrs.get("amount")) || /(?:数量|总量|总数|笔数|单数|人数|期数|户数|号数|合约数|订单数)$/.test(label))) {
    report("count-kind", node, label + ' 是计数，请显式设置 kind: "count"');
  }
}

function checkPool({ file, calls, report }) {
  if (file === rules["shared-pool"].owners) return;
  for (const { expression, arguments: args } of calls) {
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "filter") continue;
    const fn = args[0];
    if (!fn || !ts.isArrowFunction(fn) || !ts.isBinaryExpression(fn.body)) continue;
    const { left, right, operatorToken } = fn.body;
    if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && literal(right) === "ACTIVE"
      && ts.isPropertyAccessExpression(left) && left.name.text === "status" && left.expression.getText() === "pool"
      && fn.parameters[0]?.name.getText() === "pool") {
      report("shared-pool", expression, "使用 shared/lib/referenceOptions 的 activePoolList");
    }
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

export function checkComponents(script, page) {
  checkPool(script);
  const { file, elements, objects, imports, report } = script;
  if (!file.endsWith(".tsx")) return;
  const modal = "使用 BusinessRegistrationModal、BusinessActionModal、FeatureModal 或 ConfirmDialog";
  const select = "从 shared/ui 引用 Select，保留共用下拉行为";
  for (const { name, from, node } of imports.values()) {
    if (from !== "antd") continue;
    if (name === "Modal" && !rules["shared-modal"].owners.has(file)) report("shared-modal", node, modal);
    if (name === "Select" && file !== rules["no-raw-select"].owners) report("no-raw-select", node, select);
  }
  for (const { name, node, attrs, namespace } of elements) {
    for (const attr of node.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || !["style", "styles"].includes(attr.name.text)) continue;
      if (file === rules["no-inline-style"].owners && name === "Select" && attr.name.text === "style"
        && isToolbarWidth(attr.initializer?.expression)) continue;
      report("no-inline-style", attr, "样式迁移到共享 CSS 和设计令牌");
    }
    if (namespace && name === "Modal" && !rules["shared-modal"].owners.has(file)) report("shared-modal", node, modal);
    if (namespace && name === "Select" && file !== rules["no-raw-select"].owners) report("no-raw-select", node, select);
    if (file.startsWith("src/") && !file.startsWith("src/shared/ui/modals/") && registration.test(literal(attrs.get("className")) ?? "")) {
      report("registration-template", node, "使用 RegistrationSummary、RegistrationHistoryTitle、RegistrationActions 或 BusinessRegistrationSection");
    }
    if (name === "Input.Search" && file.startsWith("src/") && file !== rules["pc-toolbar-search"].owners) {
      report("pc-toolbar-search", node, "列表搜索使用 shared/ui/filters/SearchInput");
    }
    if (name === "DatePicker" && file !== rules["shared-date"].owners) report("shared-date", node, "单日期输入使用 DateField");
    if (name === "BusinessRegistrationForm" && file !== rules["shared-registration"].owners
      && ts.findAncestor(node, n => ts.isJsxElement(n) && n.openingElement.tagName.getText() === "BusinessActionModal")) {
      report("shared-registration", node, "登记表弹窗使用 BusinessRegistrationModal");
    }
    if (page && name === "StatCard") checkCount(attrs, node, report);
  }
  if (!page) return;
  for (const node of objects) checkCount(properties(node.properties), node, report);
  for (const { name, node } of elements) {
    const binding = imports.get(node.tagName.getText());
    if (binding && binding.from !== "antd" && !binding.from.startsWith("antd/")) continue;
    const rule = replacements.get(name);
    if (rule) report(rule[0], node, rule[1]);
  }
}
