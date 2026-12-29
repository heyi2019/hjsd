import ts from "typescript";

export function literal(node) {
  while (node && (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)
    || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

export function properties(nodes) {
  return new Map(nodes.filter(node => node.name).map(node => [node.name.text, node.initializer]));
}

// 单次遍历，按文件释放语法树。保留原节点用于定位、判断包含关系和组件来源。
export function parseScript(file, text, fail) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = new Map(), namespaces = new Set();
  const elements = [], objects = [], calls = [], declarations = [], strings = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const deep = from.match(/^antd\/(?:es|lib)\/([\w-]+)(?:\/index)?$/)?.[1]
      ?.replace(/(^|-)([a-z])/g, (_, __, ch) => ch.toUpperCase());
    if (from === "antd" && clause?.name) namespaces.add(clause.name.text);
    else if (clause?.name) imports.set(clause.name.text, { from: deep ? "antd" : from, name: deep ?? "default", node: clause });
    const bindings = clause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (from === "antd") namespaces.add(bindings.name.text);
      continue;
    }
    for (const node of bindings.elements) {
      if (node.isTypeOnly) continue;
      const name = (node.propertyName ?? node.name).text;
      imports.set(node.name.text, deep && name === "default" ? { from: "antd", name: deep, node } : { from, name, node });
    }
  }
  const formNames = new Set(["BusinessActionModal", "FixedForm", "BusinessRegistrationForm", "BusinessRegistrationModal", "CfgItem", "FlatCustomFields"]);
  // 仅追踪当前词法作用域中的静态绑定，参数遮蔽外层别名。循环引用终止解析。
  const scopes = new Map();
  function bind(node, value, name = node.name.text) {
    const scope = ts.findAncestor(node, n => ts.isBlock(n) || ts.isSourceFile(n) || ts.isFunctionLike(n));
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    scopes.get(scope).set(name, value);
  }
  function lookup(name, at) {
    for (let scope = at; scope; scope = scope.parent) {
      const bindings = scopes.get(scope);
      if (bindings?.has(name)) return bindings.get(name);
    }
  }
  function unwrap(node) {
    while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
    return node;
  }
  function pathOf(expr) {
    const value = unwrap(expr);
    if (!value) return;
    if (ts.isIdentifier(value)) return value.text;
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const left = pathOf(value.expression);
      const right = ts.isPropertyAccessExpression(value) ? value.name.text : literal(value.argumentExpression);
      if (left && right) return left + "." + right;
    }
  }
  function bindPattern(node, pattern, value, suffix = "") {
    if (ts.isIdentifier(pattern)) {
      bind(node, suffix && value ? { source: value, suffix } : value, pattern.text);
    } else {
      for (const item of pattern.elements) {
        if (!ts.isBindingElement(item)) continue;
        const key = (item.propertyName ?? item.name).text;
        bindPattern(node, item.name, key && !item.dotDotDotToken ? value : null, suffix + "." + key);
      }
    }
  }
  function resolve(raw, at, seen = new Set()) {
    const [root, ...rest] = raw.split(".");
    const bindingValue = lookup(root, at);
    const value = unwrap(bindingValue?.suffix ? bindingValue.source : bindingValue);
    const alias = pathOf(value);
    if (alias && !seen.has(value)) {
      seen.add(value);
      return resolve([alias + (bindingValue?.suffix ?? ""), ...rest].join("."), value, seen);
    }
    if (value === null) return { name: raw, foreign: true };
    if (namespaces.has(root)) return { name: rest.join("."), namespace: true };
    const binding = imports.get(root);
    const foreign = binding && binding.from !== "antd";
    const name = binding && (!foreign || formNames.has(binding.name)) ? [binding.name, ...rest].join(".") : raw;
    return { name, foreign };
  }
  // 只解析当前词法作用域中能确定的原生控件属性，后写属性覆盖先写属性。
  function nativeAttributes(node) {
    const result = new Map();
    const visiting = new Set();
    function read(expr, spread = false) {
      const value = unwrap(expr && ts.isJsxExpression(expr) ? expr.expression : expr);
      if (!value || visiting.has(value)) return;
      visiting.add(value);
      try {
        if (ts.isIdentifier(value)) return read(lookup(value.text, value), spread);
        if (ts.isConditionalExpression(value)) {
          return [read(value.whenTrue), read(value.whenFalse)].flat();
        }
        if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
          const key = ts.isPropertyAccessExpression(value) ? value.name.text : literal(value.argumentExpression);
          const object = read(value.expression);
          if (object && ts.isObjectLiteralExpression(object)) {
            const field = [...object.properties].reverse().find(p => p.name?.text === key);
            if (field) return read(ts.isShorthandPropertyAssignment(field) ? field.name : field.initializer);
          }
        }
        if (ts.isObjectLiteralExpression(value)) {
          if (spread) fields(value.properties);
          else return value;
        }
        return literal(value);
      } finally { visiting.delete(value); }
    }
    function fields(props) {
      for (const prop of props) {
        if (ts.isJsxSpreadAttribute(prop) || ts.isSpreadAssignment(prop)) read(prop.expression, true);
        else if (prop.name) {
          const key = ts.isComputedPropertyName(prop.name) ? read(prop.name.expression) : prop.name.text;
          if (key === "form" || key === "type") result.set(key, read(ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer));
        }
      }
    }
    fields(node.attributes.properties);
    return result;
  }
  function expandedStyles(node) {
    const styles = new Set(), seen = new Set();
    function walk(expr) {
      const value = unwrap(expr);
      if (!value || seen.has(value)) return;
      seen.add(value);
      if (ts.isIdentifier(value)) walk(lookup(value.text, value));
      else if (ts.isBinaryExpression(value) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken].includes(value.operatorToken.kind)) {
        if (value.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) walk(value.left);
        walk(value.right);
      }
      else if (ts.isConditionalExpression(value)) { walk(value.whenTrue); walk(value.whenFalse); }
      else if (ts.isCallExpression(value) && pathOf(value.expression) === "Object.assign") {
        for (const part of value.arguments) walk(part);
      }
      else if (ts.isObjectLiteralExpression(value)) for (const prop of value.properties) {
        if (ts.isSpreadAssignment(prop)) walk(prop.expression);
        else if (prop.name) {
          const key = ts.isComputedPropertyName(prop.name) ? literal(prop.name.expression) : prop.name.text;
          if (key === "style" || key === "styles") styles.add(prop);
        }
      }
    }
    for (const attr of node.attributes.properties) if (ts.isJsxSpreadAttribute(attr)) walk(attr.expression);
    return styles;
  }
  function visit(node) {
    if (ts.isParameter(node)) bindPattern(node, node.name, null);
    if (ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const)) {
      bindPattern(node, node.name, node.initializer);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const raw = node.tagName.getText(source);
      const element = ts.isJsxOpeningElement(node) ? node.parent : node;
      elements.push({ node, element, raw,
        attrs: properties(node.attributes.properties) });
    } else if (ts.isObjectLiteralExpression(node)) objects.push(node);
    else if (ts.isCallExpression(node)) calls.push(node);
    else if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) declarations.push(node);
    else if (ts.isStringLiteralLike(node)) strings.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const el of elements) Object.assign(el, resolve(el.raw, el.node));
  function report(id, node, message) {
    const line = node ? source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 : 1;
    fail(id, file, line, message);
  }
  return { file, source, imports, elements, objects, calls, declarations, strings, report, expandedStyles, nativeAttributes };
}
