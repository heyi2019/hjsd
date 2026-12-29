import ts from "typescript";

export function literal(node) {
  while (node && (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)
    || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

export function properties(nodes) {
  return new Map(nodes.filter(node => node.name).map(node => [node.name.text, node.initializer]));
}

// 只解析本次守卫快照中的本地模块。用同一棵语法树追踪别名、命名空间和多层转出。
export function scriptProject({scripts,sources}) {
  const options = {noLib:true, types:[], jsx:ts.JsxEmit.Preserve, target:ts.ScriptTarget.Latest,
    module:ts.ModuleKind.ESNext, moduleResolution:ts.ModuleResolutionKind.Bundler,
    moduleDetection:ts.ModuleDetectionKind.Force, paths:{"@/*":["./src/*"],"@h5/*":["./H5/*"]},baseUrl:"."};
  const host = ts.createCompilerHost(options,true);
  host.getCurrentDirectory = () => "/";
  host.directoryExists = dir => /^\/(?:src|H5|$)/.test(dir);
  const read = file => sources.get(file.replace(/^\//,""));
  host.fileExists = file => read(file) !== undefined;
  host.readFile = read;
  host.getSourceFile = file => read(file) === undefined ? undefined :
    ts.createSourceFile(file,read(file),options.target,true);
  const program = ts.createProgram(scripts.filter(file=>!file.endsWith(".test.tsx")), options, host);
  const checker = program.getTypeChecker();
  function implementation(node, seen = new Set()) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isFunctionLike(node)) return node;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
      return implementation(node.expression,seen);
    if (ts.isCallExpression(node)) {
      if (/^(?:React\.)?(?:memo|forwardRef|useCallback)$/.test(node.expression.getText()))
        return implementation(node.arguments[0],seen);
      return;
    }
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const decl = symbol?.valueDeclaration;
    if (!decl) return;
    if (ts.isFunctionLike(decl)) return decl;
    if (ts.isVariableDeclaration(decl) && !(decl.parent.flags & ts.NodeFlags.Const)) return;
    if (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl))
      return implementation(decl.initializer,seen);
    if (ts.isExportAssignment(decl)) return implementation(decl.expression,seen);
  }
  const modules = new Map();
  return {implementation,source:file=>program.getSourceFile(file),modules};
}

export function parseScript(file, text, fail, project) {
  const source = project?.source(file) ?? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (project?.modules.has(source)) return project.modules.get(source);
  const imports = new Map(), namespaces = new Set();
  const fragments = [], elements = [], objects = [], calls = [], declarations = [], strings = [];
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
  const formNames = new Set(["BusinessActionModal", "FixedForm", "BusinessRegistrationForm", "BusinessRegistrationModal", "CfgItem", "FlatCustomFields", "FieldConfigScope", "FieldConfigBoundary", "FieldConfigContext"]);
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
  function bindPattern(node, pattern, value, suffix = "", fallback) {
    if (ts.isIdentifier(pattern)) {
      bind(node, suffix && value ? { source: value, suffix, fallback } : value, pattern.text);
    } else {
      const excluded = new Set();
      for (const [index,item] of pattern.elements.entries()) {
        if (!ts.isBindingElement(item)) continue;
        const property = item.propertyName ?? item.name;
        const key = ts.isArrayBindingPattern(pattern) ? String(index) :
          ts.isComputedPropertyName(property) ? literal(property.expression) : property.text;
        if (value && item.dotDotDotToken && ts.isObjectBindingPattern(pattern) && ts.isIdentifier(item.name)) {
          bind(node,{source:value,suffix,excluded},item.name.text);
          continue;
        }
        if (key) excluded.add(key);
        bindPattern(node, item.name, key && !item.dotDotDotToken ? value : null, suffix + "." + key, item.initializer);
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
    return { name, foreign, binding };
  }
  // 只保留调用方关心的属性。每个分支独立按书写顺序覆盖，缺省分支沿用已有值。
  function attributeVariants(node, keys, nested, props = node.attributes.properties) {
    const seen = new Set();
    function values(expr) {
      const value = unwrap(expr && ts.isJsxExpression(expr) ? expr.expression : expr);
      if (!value || seen.has(value)) return [undefined];
      seen.add(value);
      try {
        if (ts.isIdentifier(value)) {
          const init = lookup(value.text, value);
          if (init?.excluded) return [value];
          if (init?.suffix) {
            let variants = [init.source];
            for (const key of init.suffix.slice(1).split(".")) {
              variants = variants.flatMap(expr => spread(expr, [new Map()], new Set([key]))
                .flatMap(row => values(row.get(key))));
            }
            // 运行时调用的解构结果保留为未知标识符，不能当作显式 undefined。
            if (!init.fallback && !ts.isObjectLiteralExpression(initializer(init.source)) && variants.every(v => !v)) return [value];
            return init.fallback ? variants.flatMap(v =>
              !v || (ts.isIdentifier(v) && v.text === "undefined") ? values(init.fallback) : [v]) : variants;
          }
          if (init) return values(init);
        }
        if (ts.isConditionalExpression(value)) return [...values(value.whenTrue), ...values(value.whenFalse)];
        if (ts.isBinaryExpression(value)) {
          const op = value.operatorToken.kind;
          if (op === ts.SyntaxKind.AmpersandAmpersandToken) return [undefined, ...values(value.right)];
          if ([ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken].includes(op))
            return [...values(value.left), ...values(value.right)];
        }
        if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
          const key = ts.isPropertyAccessExpression(value) ? value.name.text : literal(value.argumentExpression);
          if (key) return spread(value.expression, [new Map()], new Set([key])).flatMap(map =>
            map.has(key) ? values(map.get(key)) : [value]);
        }
        return [value];
      } finally { seen.delete(value); }
    }
    function spread(expr, rows, names) {
      return values(expr).flatMap(value => {
        if (!value || seen.has(value)) return rows;
        const rest = ts.isIdentifier(value) && lookup(value.text,value);
        if (rest?.excluded) {
          seen.add(value);
          try {
            const kept = new Set([...names].filter(name => !rest.excluded.has(name)));
            let sources = [rest.source];
            for (const key of rest.suffix.split(".").slice(1)) {
              sources = sources.flatMap(source => spread(source,[new Map()],new Set([key])).map(row => row.get(key)));
            }
            return sources.flatMap(source => spread(source,rows,kept));
          } finally { seen.delete(value); }
        }
        if (ts.isObjectLiteralExpression(value)) {
          seen.add(value);
          try { return fields(value.properties, rows, names); }
          finally { seen.delete(value); }
        }
        if (ts.isCallExpression(value) && pathOf(value.expression) === "Object.assign") {
          seen.add(value);
          try { return value.arguments.reduce((r, arg) => spread(arg, r, names), rows); }
          finally { seen.delete(value); }
        }
        // 未知展开可能覆盖此前安全的原生按钮类型，也可能保留原值。
        if (names.has("type")) return [...rows, ...rows.map(row => new Map(row).set("type", undefined))];
        return rows;
      });
    }
    function fields(props, rows, names) {
      for (const prop of props) {
        if (ts.isJsxSpreadAttribute(prop) || ts.isSpreadAssignment(prop)) {
          rows = spread(prop.expression, rows, names);
        } else if (prop.name) {
          const key = ts.isComputedPropertyName(prop.name) ? literal(values(prop.name.expression)[0]) : prop.name.text;
          if (!names.has(key)) continue;
          const init = ts.isShorthandPropertyAssignment(prop) ? prop.name : ts.isMethodDeclaration(prop) ? prop : prop.initializer;
          rows = rows.map(row => new Map(row).set(key, init));
        }
      }
      return rows;
    }
    const names = new Set(keys);
    const rows = fields(props, [new Map()], nested ? new Set([nested]) : names);
    const expanded = nested ? rows.flatMap(row => spread(row.get(nested), [new Map()], names)) : rows;
    // role 与键盘处理共用同一条件时，仅检查按钮实际出现的分支。
    let variants = expanded.flatMap(row => {
      const role = initializer(row.get("role")?.expression ?? row.get("role"));
      if (!role || !ts.isConditionalExpression(role) || !ts.isIdentifier(role.condition)) return [row];
      return ["whenTrue","whenFalse"].map(branch => {
        const result = new Map(row).set("role",role[branch]);
        for (const key of ["onKeyDown","onKeyUp"]) {
          const handler = initializer(row.get(key)?.expression ?? row.get(key));
          if (handler && ts.isConditionalExpression(handler) && ts.isIdentifier(handler.condition)
              && handler.condition.text === role.condition.text) result.set(key,handler[branch]);
        }
        return result;
      });
    });
    for (const key of ["type","role","onKeyDown","onKeyUp","onFinish","scope","value","active","onClick"]) {
      if (!names.has(key)) continue;
      variants = variants.flatMap(row => !row.has(key) ? [row] :
        values(row.get(key)).map(value => {
          const result = new Map(row);
          if (!value || value.kind === ts.SyntaxKind.NullKeyword || ts.isVoidExpression(value) ||
              (ts.isIdentifier(value) && value.text === "undefined")) result.delete(key);
          else result.set(key, key === "type" || key === "role" ? literal(value) : value);
          return result;
        }));
    }
    return variants;
  }
  function expandedStyles(node) {
    const styles = new Set();
    const props = node.attributes.properties.filter(ts.isJsxSpreadAttribute);
    for (const row of attributeVariants(node,["style","styles"],undefined,props)) {
      for (const value of row.values()) if (value) styles.add(value.parent);
    }
    return styles;
  }
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) bind(node.parent, node, node.name.text);
    if (ts.isParameter(node)) bindPattern(node, node.name, null);
    if (ts.isVariableDeclaration(node)) {
      bindPattern(node, node.name, (node.parent.flags & ts.NodeFlags.Const) ? node.initializer : null);
    }
    if (ts.isJsxFragment(node)) fragments.push(node);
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
  function initializer(expr) {
    const seen = new Set();
    while (expr && ts.isIdentifier(expr) && !seen.has(expr)) {
      seen.add(expr);
      const binding = lookup(expr.text,expr);
      if (!binding || binding.suffix || binding.excluded) break;
      expr = unwrap(binding);
    }
    return expr;
  }
  // 仅识别有明确来源的命令式调用，保留同名的业务方法和被局部绑定遮蔽的全局函数。
  function origin(expr, seen = new Set()) {
    const value = unwrap(expr);
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (ts.isIdentifier(value)) {
      const local = lookup(value.text,value);
      if (local !== undefined) {
        if (!local || local.excluded) return;
        const source = origin(local.source ?? local,seen);
        return source && source + (local.suffix ?? "");
      }
      if (namespaces.has(value.text)) return "antd";
      const binding = imports.get(value.text);
      if (binding) return binding.from + "." + binding.name;
      if (["window","globalThis","confirm"].includes(value.text)) return value.text;
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const base = origin(value.expression, seen);
      const key = ts.isPropertyAccessExpression(value) ? value.name.text : value.argumentExpression && ts.isNumericLiteral(value.argumentExpression) ? value.argumentExpression.text : literal(value.argumentExpression);
      if (base && key) return base + "." + key;
    }
    if (ts.isCallExpression(value)) {
      const base = origin(value.expression,seen);
      if (base) return base + "()";
    }
  }
  function moduleOf(node) {
    const target = node.getSourceFile();
    return target === source ? script : parseScript(target.fileName.replace(/^\//,""),target.text,fail,project);
  }
  const script = { file, source, moduleOf, implementation:project?.implementation, origin, initializer, imports, fragments, elements, objects, calls, declarations, strings, report, expandedStyles, attributeVariants };
  project?.modules.set(source,script);
  return script;
}
