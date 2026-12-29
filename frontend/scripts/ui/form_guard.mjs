import { posix as path } from "node:path";
import ts from "typescript";
import { rules } from "./guard_rules.mjs";
import { literal, properties } from "./guard_syntax.mjs";

const fixedComponents = new Map([
  ["FixedForm", "src/shared/ui/FixedForm"],
  ["BusinessRegistrationForm", "src/shared/ui/modals/BusinessRegistrationForm"],
  ["BusinessRegistrationModal", "src/shared/ui/modals/BusinessRegistrationModal"],
]);

function sharedForm({ file, imports }, { name, node }) {
  const binding = imports.get(node.tagName.getText());
  if (!binding || binding.name !== name || !fixedComponents.has(name)) return false;
  const source = binding.from.startsWith("@/") ? "src/" + binding.from.slice(2)
    : path.join(path.dirname(file), binding.from);
  return source === fixedComponents.get(name) || (name !== "FixedForm" && source === "src/shared/ui");
}

function formAttributes({ name, attrs }) {
  if (name === "BusinessRegistrationModal") {
    const props = attrs.get("formProps")?.expression;
    if (props && ts.isObjectLiteralExpression(props)) return properties(props.properties);
  }
  return attrs;
}

const contains = (outer, inner) => outer.pos <= inner.pos && inner.end <= outer.end;
export function checkForms(script, fixedPurposes) {
  const { elements, imports, calls, declarations } = script;
  const fromConfig = name => imports.get(name)?.from.endsWith("configurable-field/context");
  const providers = elements.filter(({ name }) =>
    ["FieldConfigScope", "FieldConfigBoundary", "FieldConfigContext.Provider"].includes(name) && fromConfig(name.split(".")[0]));
  const hooks = calls.filter(call => call.expression.getText() === "useOrderFormConfig" && fromConfig("useOrderFormConfig"));
  const renderers = new Set(declarations.filter(fn =>
    providers.some(p => contains(fn, p.element))).map(fn => fn.name?.text).filter(Boolean));
  let wired = 0;
  for (const form of elements) {
    const { name, element, node, attrs } = form;
    if (name !== "Form" && !fixedComponents.has(name)) continue;
    const fields = formAttributes(form);
    if (!fields.has("onFinish") && !fields.has("fixedPurpose") && name !== "FixedForm") continue;
    // 底层登记容器同时承接两种字段模式，在调用处检查提交配置。
    if (name === "Form" && script.file === rules["form-scope"].owners
      && ts.findAncestor(node, n => ts.isFunctionDeclaration(n) && n.name?.text === "BusinessRegistrationForm")
      && fields.has("data-form-scope") && fields.has("data-form-purpose")) continue;
    if (fields.has("fixedPurpose") || name === "FixedForm") {
      const configurable = fields.has("scope") || elements.some(child =>
        ["CfgItem", "FlatCustomFields"].includes(child.name) && contains(element, child.element));
      if (!sharedForm(script, form) || !fixedPurposes.has(literal(fields.get("fixedPurpose"))) || configurable) {
        script.report("form-scope", node, "固定表单须使用共享组件和明确的固定用途，不得覆盖可配置作用域");
      }
      continue;
    }
    if (renderers.has(attrs.get("renderContent")?.expression?.text)
      || providers.some(p => contains(element, p.element) || contains(p.element, element))
      || hooks.some(hook => ts.findAncestor(hook, n => ts.isFunctionLike(n) && contains(n, element)))) {
      wired++;
    } else {
      script.report("form-scope", node, "录入表单请接入设置中的表单字段配置，固定操作须声明固定用途");
    }
  }
  return wired;
}
