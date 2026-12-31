/** 只缩小可证明的 test 回调和 workflow.send，返回候选文件的声明行。 */
import { readFileSync } from "node:fs";
import ts from "typescript";

function parse(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) throw Error(path);
  return file;
}

function walk(node, visit) {
  if (visit(node) !== false) ts.forEachChild(node, child => { walk(child, visit); });
}

function testCall(node) {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "test";
}

function line(file, node) {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

// 只忽略回调函数。新增、删除、改名、钩子及公共数据变化均保留整份规格。
function cases(file) {
  const entries = [];
  let skeleton = "", offset = 0;
  walk(file, node => {
    if (!testCall(node)) return;
    const callback = node.arguments.at(-1);
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return;
    skeleton += file.text.slice(offset, callback.getStart(file)) + "\0";
    offset = callback.end;
    entries.push({ line: line(file, node), text: callback.getText(file), callback });
    return false;
  });
  return { entries, skeleton: skeleton + file.text.slice(offset) };
}

function changedLines(path, [before, after]) {
  const old = cases(parse(path, before)), current = cases(parse(path, after));
  if (old.skeleton !== current.skeleton || old.entries.length !== current.entries.length) return [];
  return current.entries.filter((item, i) => item.text !== old.entries[i].text).map(item => item.line);
}

function withoutSend(file) {
  const workflow = file.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "workflow");
  const send = workflow?.body?.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "send");
  if (!send?.body) throw Error("send");
  const outside = file.text.slice(0, send.body.pos) + file.text.slice(send.body.end);
  // 除声明和返回对象外的内部引用意味着其他方法也可能受影响。
  const refs = [];
  walk(workflow, n => {
    if (n === send) return false;
    if (ts.isIdentifier(n) && n.text === "send") refs.push(n);
  });
  if (refs.length !== 1 || !ts.isShorthandPropertyAssignment(refs[0].parent)) throw Error("send references");
  return outside;
}

function callers(path, source) {
  const file = parse(path, source);
  const imports = file.statements.filter(n => ts.isImportDeclaration(n) && n.moduleSpecifier.text.endsWith("/modal-workflows"));
  if (imports.length !== 1 || source.split("modal-workflows").length !== 2) throw Error(path);
  const clause = imports[0].importClause;
  if (clause?.name || !clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) throw Error(path);
  const member = clause.namedBindings.elements.find(n => (n.propertyName ?? n.name).text === "workflow");
  if (!member) return [];
  const affected = new Set(), lines = new Set();
  function mark(node) {
    for (let p = node.parent; p; p = p.parent) {
      if (testCall(p)) { lines.add(line(file, p)); return; }
      if (ts.isFunctionDeclaration(p) && p.parent === file && p.name && !p.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        affected.add(p.name.text);
        return;
      }
    }
    throw Error(path);
  }
  walk(file, n => {
    if (n === imports[0]) return false;
    if (!ts.isIdentifier(n) || n.text !== member.name.text) return;
    const call = n.parent, decl = call.parent;
    if (!ts.isCallExpression(call) || call.expression !== n || !ts.isVariableDeclaration(decl)
        || decl.initializer !== call || !ts.isObjectBindingPattern(decl.name)) throw Error(path);
    for (const binding of decl.name.elements) {
      const key = binding.propertyName ?? binding.name;
      if (binding.dotDotDotToken || !ts.isIdentifier(key)) throw Error(path);
      if (key.text === "send") mark(n);
    }
  });
  // 沿本文件的辅助函数反向追到 test；出现跨文件传递、钩子或动态引用时回退。
  for (const name of affected) {
    walk(file, n => {
      if (!ts.isIdentifier(n) || n.text !== name || (ts.isFunctionDeclaration(n.parent) && n.parent.name === n)) return;
      mark(n);
    });
  }
  if (affected.size && !lines.size) throw Error(path);
  return [...lines];
}

if (process.argv[2] === "--warm-keys") {
  const { caseInputs } = await import("./shared-ui-impact.mjs");
  const keys = {};
  for (const path of JSON.parse(readFileSync(0, "utf8"))) {
    const text = readFileSync(path, "utf8");
    const file = parse(path, text);
    const { entries } = cases(file);
    const split = caseInputs(file, entries.map(item => item.callback));
    if (!split || /\beval\s*\(/.test(text)) continue;
    if (/describe\.serial|mode\s*:\s*["']serial/.test(text)) continue;
    const lines = {};
    entries.forEach(({ line }, i) => (lines[line] ??= []).push(split.bodies[i]));
    keys[path] = { common: split.common, lines };
  }
  process.stdout.write(JSON.stringify(keys));
} else {
  const { changed, consumers } = JSON.parse(readFileSync(0, "utf8"));
  const selected = new Map();
  function add(path, lines) {
    if (!lines.length || !path.endsWith(".spec.ts") || /describe\.serial|mode\s*:\s*["']serial/.test(consumers[path] ?? changed[path][1]))
      throw Error(path);
    selected.set(path, [...new Set([...(selected.get(path) ?? []), ...lines])].sort((a, b) => a - b));
  }
  for (const [path, pair] of Object.entries(changed)) {
    if (path.endsWith(".spec.ts")) add(path, changedLines(path, pair));
    else {
      if (path !== "tests/e2e/support/modal-workflows.ts" || withoutSend(parse(path, pair[0])) !== withoutSend(parse(path, pair[1])))
        throw Error(path);
      let found = false;
      for (const [consumer, source] of Object.entries(consumers)) {
        const lines = callers(consumer, source);
        if (lines.length) { add(consumer, lines); found = true; }
      }
      if (!found) throw Error(path);
    }
  }
  console.log(JSON.stringify(Object.fromEntries(selected)));
}
