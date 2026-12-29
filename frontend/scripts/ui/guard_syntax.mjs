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
    if (from === "antd" && clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (from === "antd") namespaces.add(bindings.name.text);
      continue;
    }
    for (const node of bindings.elements) {
      if (!node.isTypeOnly) imports.set(node.name.text, { from, name: (node.propertyName ?? node.name).text, node });
    }
  }
  const formNames = new Set(["FixedForm", "BusinessRegistrationForm", "BusinessRegistrationModal", "CfgItem", "FlatCustomFields"]);
  function resolve(name) {
    const [root, ...rest] = name.split(".");
    if (namespaces.has(root)) return rest.join(".");
    const binding = imports.get(root);
    return binding && (binding.from === "antd" || formNames.has(binding.name))
      ? [binding.name, ...rest].join(".") : name;
  }
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const raw = node.tagName.getText(source);
      const element = ts.isJsxOpeningElement(node) ? node.parent : node;
      elements.push({ node, element, name: resolve(raw), namespace: namespaces.has(raw.split(".")[0]),
        attrs: properties(node.attributes.properties) });
    } else if (ts.isObjectLiteralExpression(node)) objects.push(node);
    else if (ts.isCallExpression(node)) calls.push(node);
    else if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) declarations.push(node);
    else if (ts.isStringLiteralLike(node)) strings.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  function report(id, node, message) {
    const line = node ? source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 : 1;
    fail(id, file, line, message);
  }
  return { file, source, imports, elements, objects, calls, declarations, strings, report };
}
