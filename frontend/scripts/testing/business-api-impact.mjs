/** 用 TypeScript AST 追踪资源 API 的实际业务消费者；全局消费者或未知边界返回 null。 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import ts from 'typescript';

export function businessApiImpact(root, paths) {
  const domains = new Set(['business', 'customers', 'finance', 'operations', 'settings', 'workbench']);
  if (!paths.length || paths.some(p => !/^frontend\/src\/shared\/api\/[^/]+\.api\.ts$/.test(p))) return null;
  const files = new Set();
  function walk(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) files.add(path);
    }
  }
  walk(resolve(root, 'frontend/src')); walk(resolve(root, 'frontend/H5'));
  const reverse = new Map();
  let unknownDynamicImport = false;
  function sourcePath(from, name) {
    let base;
    if (name.startsWith('@/')) base = resolve(root, 'frontend/src', name.slice(2));
    else if (name.startsWith('@h5/')) base = resolve(root, 'frontend/H5', name.slice(4));
    else if (name.startsWith('.')) base = resolve(dirname(from), name);
    else return null;
    return [base, ...['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'].map(s => base + s)].find(p => files.has(p));
  }
  for (const file of files) {
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    if (tree.parseDiagnostics.length) return null;
    function visit(node) {
      let name;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) name = node.moduleSpecifier.text;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) name = node.arguments[0].text;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0]))) unknownDynamicImport = true;
      if (name) {
        const target = sourcePath(file, name);
        if (target) reverse.set(target, [...(reverse.get(target) || []), file]);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  if (unknownDynamicImport) return null;
  const consumers = new Set(), affected = new Set(), visited = new Set();
  const pending = paths.map(p => resolve(root, p));
  if (pending.some(p => !files.has(p))) return null;
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const parents = reverse.get(file) || [];
    if (!parents.length) return null;
    for (const parent of parents) {
      const path = relative(root, parent).replaceAll('\\', '/');
      const match = /^frontend\/(?:src|H5)\/([^/]+)\//.exec(path);
      if (match && domains.has(match[1])) { affected.add(match[1]); consumers.add(path); }
      else if (path.startsWith('frontend/src/shared/') || path.startsWith('frontend/H5/shared/')) pending.push(parent);
      else return null;
    }
  }
  return affected.size && affected.size < domains.size ? { domains: [...affected].sort(), consumers: [...consumers].sort() } : null;
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  process.stdout.write(JSON.stringify(businessApiImpact(process.argv[2], process.argv.slice(3))));
}
