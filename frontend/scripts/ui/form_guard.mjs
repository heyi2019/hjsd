import { posix as path } from "node:path";
import ts from "typescript";
import { rules } from "./guard_rules.mjs";
import { literal } from "./guard_syntax.mjs";

const fixedComponents = new Map([
  ["FixedForm", "src/shared/ui/FixedForm"],
  ["BusinessRegistrationForm", "src/shared/ui/modals/BusinessRegistrationForm"],
  ["BusinessRegistrationModal", "src/shared/ui/modals/BusinessRegistrationModal"],
]);

function sharedForm({ file }, { name, binding }) {
  if (!binding || binding.name !== name || !fixedComponents.has(name)) return false;
  const source = binding.from.startsWith("@/") ? "src/" + binding.from.slice(2)
    : path.join(path.dirname(file), binding.from);
  return source === fixedComponents.get(name) || (name !== "FixedForm" && source === "src/shared/ui");
}

const contains = (outer, inner) => outer.pos <= inner.pos && inner.end <= outer.end;
export function checkForms(script, fixedPurposes) {
  const { elements } = script;
  const providers = elements.filter(({ name, binding, attrs, element }) => {
    if (!binding || !ts.isJsxElement(element) || !element.children.some(child =>
      ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child) ||
      (ts.isJsxExpression(child) && child.expression))) return false;
    const source = binding.from.startsWith("@/") ? "src/" + binding.from.slice(2)
      : path.join(path.dirname(script.file),binding.from);
    if (source !== "src/shared/forms/configurable-field/context") return false;
    if (name === "FieldConfigContext.Provider") return attrs.has("value");
    return (name === "FieldConfigScope" || name === "FieldConfigBoundary") && attrs.has("scope");
  });
  // renderContent 接收的表单节点必须在配置提供者内部渲染。
  function wrapsForm(renderer) {
    const fn = script.initializer(renderer);
    if (!fn || !ts.isFunctionLike(fn)) return false;
    const param = fn.parameters[0]?.name;
    if (!param || !ts.isIdentifier(param)) return false;
    function renders(node) {
      if (ts.isJsxExpression(node) && node.expression && ts.isIdentifier(node.expression)
          && node.expression.text === param.text) return true;
      return ts.forEachChild(node,renders);
    }
    return providers.some(p => contains(fn,p.element) && renders(p.element));
  }
  let wired = 0;
  for (const form of elements) {
    const { name, element, node, attrs } = form;
    if (name !== "Form" && !fixedComponents.has(name)) continue;
    const variants = script.attributeVariants(node, ["onFinish","fixedPurpose","scope","data-form-scope","data-form-purpose"],
      name === "BusinessRegistrationModal" ? "formProps" : undefined);
    for (const fields of variants) {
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
      const children = elements.filter(child => ["CfgItem","FlatCustomFields"].includes(child.name) && contains(element,child.element));
      const inside = providers.filter(p => contains(element,p.element) && !contains(node,p.element));
      const scoped = inside.length > 0 && children.every(child =>
        inside.some(p => contains(p.element,child.element)));
      if (providers.some(p => contains(p.element,element)) || scoped ||
          wrapsForm(attrs.get("renderContent")?.expression)) {
        wired++;
      } else {
        script.report("form-scope", node, "录入表单请接入设置中的表单字段配置，固定操作须声明固定用途");
      }
    }
  }
  return wired;
}
