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

const inputs = new Set(["CfgItem","FlatCustomFields","input","select","textarea","Input","Input.TextArea","InputNumber","Select","DatePicker"]);
function hidden(node) {
  return node.attributes.properties.some(p => p.name?.text === "hidden" && (!p.initializer ||
    p.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword) ||
    p.name?.text === "type" && literal(p.initializer) === "hidden");
}
function rendersInput(script, node, name, seen = new Set()) {
  if (/^[a-z]/.test(name) && !name.includes(".")) return inputs.has(name);
  const fn = script.implementation?.(node.tagName);
  // 项目组件即使与控件同名也必须核实其返回值。
  if (!fn) return inputs.has(name) || (name === "Form.Item" && node.attributes.properties.some(p=>p.name?.text === "name"));
  if (!fn.body || seen.has(fn)) return false;
  seen.add(fn);
  function inspect(child) {
    if (ts.isFunctionLike(child)) {
      const parent = child.parent;
      if (ts.isJsxExpression(parent) || (ts.isCallExpression(parent) &&
          ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "map"))
        return ts.isBlock(child.body) ? returns(child.body) : inspect(child.body);
      return false;
    }
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      const opening = child.openingElement ?? child;
      const tag = opening.tagName.getText();
      if (hidden(opening) || tag === "form" || tag === "Form" || fixedComponents.has(tag)) return false;
      if (rendersInput(script,opening,tag,seen)) return true;
    }
    return ts.forEachChild(child,inspect);
  }
  function returns(child) {
    if (ts.isFunctionLike(child)) return false;
    if (ts.isReturnStatement(child)) return child.expression && inspect(child.expression);
    return ts.forEachChild(child,returns);
  }
  return ts.isBlock(fn.body) ? returns(fn.body) : inspect(fn.body);
}

const contains = (outer, inner) => outer.pos <= inner.pos && inner.end <= outer.end;
export function checkForms(script, fixedPurposes) {
  const { elements } = script;
  const providers = elements.filter(({ name, binding, element }) => {
    if (!binding || !ts.isJsxElement(element) || !element.children.some(child =>
      ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child) ||
      (ts.isJsxExpression(child) && child.expression))) return false;
    const source = binding.from.startsWith("@/") ? "src/" + binding.from.slice(2)
      : path.join(path.dirname(script.file),binding.from);
    if (source !== "src/shared/forms/configurable-field/context") return false;
    return ["FieldConfigContext.Provider","FieldConfigScope","FieldConfigBoundary"].includes(name);
  });
  // JSX 由外向内遍历，距字段最近的提供者决定配置，失效时不能退回外层。
  function nearest(element) {
    return providers.findLast(p => contains(p.element,element));
  }
  function matches(provider,scope) {
    if (!provider) return false;
    const key = provider.name === "FieldConfigContext.Provider" ? "value" : "scope";
    return script.attributeVariants(provider.node,[key,"active"]).every(fields => {
      if (fields.get("active")?.kind === ts.SyntaxKind.FalseKeyword) return false;
      const value = fields.get(key);
      if (scope && key === "scope" && literal(value) && literal(value) !== scope) return false;
      return value && value.kind !== ts.SyntaxKind.FalseKeyword && literal(value)?.trim() !== "" &&
        !(ts.isObjectLiteralExpression(value) && !value.properties.length);
    });
  }
  // renderContent 接收的表单节点必须在配置提供者内部渲染。
  function wrapsForm(renderer, scope, outer) {
    const fn = script.initializer(renderer);
    if (!fn?.body || !ts.isFunctionLike(fn)) return matches(outer,scope);
    const param = fn.parameters[0]?.name;
    if (!param || !ts.isIdentifier(param)) return matches(outer,scope);
    const placements = [];
    function visit(node) {
      if (ts.isJsxExpression(node) && node.expression && ts.isIdentifier(node.expression)
          && node.expression.text === param.text) placements.push(nearest(node));
      ts.forEachChild(node,visit);
    }
    visit(fn.body);
    return placements.length > 0 && placements.every(p => matches(p ?? outer,scope));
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
      const nested = elements.filter(child => child !== form && contains(element,child.element) &&
        (["form","Form"].includes(child.name) || fixedComponents.has(child.name)));
      const own = child => contains(element,child.element) && !contains(node,child.element) &&
        !nested.some(inner => contains(inner.element,child.element));
      const scope = literal(fields.get("scope"));
      const outer = nearest(element);
      const renderer = attrs.get("renderContent")?.expression;
      const wrapped = wrapsForm(renderer,scope,outer);
      const inside = providers.filter(own);
      const covered = child => {
        const provider = nearest(child.element);
        return provider && own(provider) ? matches(provider,scope) : wrapped;
      };
      const children = elements.filter(own);
      const controls = children.filter(child => !inside.includes(child) &&
        !children.some(parent => contains(parent.element,child.element) && hidden(parent.node)) &&
        rendersInput(script,child.node,child.name));
      if (controls.length ? controls.every(covered) : wrapped) {
        wired++;
      } else {
        script.report("form-scope", node, "录入表单请接入设置中的表单字段配置，固定操作须声明固定用途");
      }
    }
  }
  return wired;
}
