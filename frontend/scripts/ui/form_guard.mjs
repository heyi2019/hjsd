import ts from "typescript";
import { checkTargets } from "./guard_exceptions.mjs";
import { rules } from "./guard_rules.mjs";
import { properties } from "./guard_syntax.mjs";

function formTarget({ name, node, attrs }) {
  const props = attrs.get("formProps")?.expression;
  const finish = attrs.get("onFinish")?.expression ?? props?.properties?.find(item => item.name?.text === "onFinish");
  let handler = finish?.initializer ?? finish;
  if (handler && ts.isShorthandPropertyAssignment(handler)) handler = handler.name;
  if (handler && ts.isConditionalExpression(handler)) handler = handler.condition;
  if (handler && ts.isArrowFunction(handler)) {
    let call = handler.body;
    if (ts.isBlock(call)) call = call.statements[0]?.expression;
    if (call && (ts.isAwaitExpression(call) || ts.isVoidExpression(call))) call = call.expression;
    handler = call && ts.isCallExpression(call) ? call.expression : undefined;
  }
  return { node, target: name + ":" + handler?.getText() };
}

function submits({ name, attrs }) {
  if (!["Form", "BusinessRegistrationForm", "BusinessRegistrationModal"].includes(name)) return false;
  if (attrs.has("onFinish")) return true;
  const props = attrs.get("formProps")?.expression;
  return props && ts.isObjectLiteralExpression(props) && properties(props.properties).has("onFinish");
}

const contains = (outer, inner) => outer.pos <= inner.pos && inner.end <= outer.end;
export function checkForms(script) {
  const { elements, imports, calls, declarations } = script;
  const forms = elements.filter(submits);
  const fromConfig = name => imports.get(name)?.from.endsWith("configurable-field/context");
  const providers = elements.filter(({ name }) =>
    ["FieldConfigScope", "FieldConfigBoundary", "FieldConfigContext.Provider"].includes(name) && fromConfig(name.split(".")[0]));
  const hooks = calls.filter(call => call.expression.getText() === "useOrderFormConfig" && fromConfig("useOrderFormConfig"));
  const renderers = new Set(declarations.filter(fn =>
    providers.some(p => contains(fn, p.element))).map(fn => fn.name?.text).filter(Boolean));
  const missing = forms.filter(({ element, attrs }) =>
    !renderers.has(attrs.get("renderContent")?.expression?.text) &&
    !providers.some(p => contains(element, p.element) || contains(p.element, element))
    && !hooks.some(hook => ts.findAncestor(hook, n => ts.isFunctionLike(n) && contains(n, element))));
  checkTargets(script, "form-scope", rules["form-scope"].exception, missing.map(formTarget),
    "录入表单请接入设置中的表单字段配置，固定字段操作须登记归属和提交函数");
  return forms.length - missing.length;
}
