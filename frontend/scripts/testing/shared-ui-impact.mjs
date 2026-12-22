/** 按 TypeScript 反向依赖选择页面与组件测试。无法追踪时交由调用方回退全量。 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";

const cardSuite = "tests/frontend/module/shared/ui/ListPanelCard.test.tsx";
const atomSuite = "tests/frontend/module/shared/ui/ui.atoms.test.tsx";
const listSources = new Set([
  "src/shared/ui/ListCard.tsx",
  "src/shared/ui/ListPanelCard.tsx",
  "src/shared/ui/ListFilterToggle.tsx",
  "src/shared/ui/toolbar/ListFilterBar.tsx",
  "src/shared/ui/toolbar/useListFilterExpansion.ts",
  "src/shared/ui/toolbar/DesktopToolbar.tsx",
  "H5/shared/ui/H5PeriodFilterBar.tsx",
]);
// H5 库存台账也直接使用 ui-list-card--h5 等类名，公共 CSS 不能按组件导入关系收窄。

function reverseImports(root) {
  const frontend = resolve(root, "frontend");
  const config = ts.readConfigFile(resolve(frontend, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error("无法读取前端配置");
  const { options, fileNames, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, frontend);
  if (errors.length) throw new Error("无法解析前端配置");
  const cache = ts.createModuleResolutionCache(frontend, x => x, options);
  const parents = new Map();
  for (const file of fileNames) {
    if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    if (source.parseDiagnostics.length) throw new Error("源码语法错误：" + file);
    function visit(node) {
      let target;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) target = node.moduleSpecifier;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        target = node.arguments[0];
        if (!target || !ts.isStringLiteralLike(target)) throw new Error("无法静态分析动态导入：" + file);
      }
      if (target && ts.isStringLiteralLike(target) && /^(?:\.|@\/|@h5\/|@fixtures\/)/.test(target.text)) {
        const specifier = target.text;
        const path = specifier.endsWith(".css")
          ? resolve(dirname(file), specifier.replace(/^@h5\//, frontend + "/H5/").replace(/^@\//, frontend + "/src/"))
          : ts.resolveModuleName(specifier, file, options, ts.sys, cache).resolvedModule?.resolvedFileName;
        if (!path && !target.text.endsWith("?raw") && !/\.(css|svg|png|webp|jpg)(\?|$)/.test(target.text)) {
          throw new Error(`无法解析 ${file} 的依赖 ${target.text}`);
        }
        if (path) {
          if (!parents.has(path)) parents.set(path, new Set());
          parents.get(path).add(file);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return parents;
}

export function sharedUiImpact(root, changes, sources = new Set()) {
  const entries = new Set();
  for (const rel of changes) {
    if (!listSources.has(rel) || !existsSync(resolve(root, "frontend", rel))) return null;
    entries.add(resolve(root, "frontend", rel));
  }
  for (const rel of sources) {
    const path = resolve(root, "frontend", rel);
    if (!existsSync(path) || !/\.(tsx?|css)$/.test(rel) || rel.endsWith(".d.ts")) return null;
    entries.add(path);
  }
  const suites = new Set(changes.size ? [cardSuite, atomSuite] : []);
  // 订单收支入账后出现在资金明细，两个页面通过后端流水关联。
  if ([...sources].some(path => path.startsWith("src/finance/cashflow/"))) {
    suites.add("tests/frontend/module/finance/cashflow/FinancePage.cashflow.test.tsx");
  }
  if ([...suites].some(file => !existsSync(resolve(root, file)))) return null;
  const parents = reverseImports(root);
  for (const entry of entries) {
    const queue = new Set([entry]);
    let hasPageTest = false;
    let hasTest = false;
    for (const file of queue) {
      const name = relative(root, file).split(sep).join("/");
      if (/^tests\/frontend\/.*\.(test|spec)\.tsx?$/.test(name)) {
        suites.add(name);
        hasTest = true;
        if (/^tests\/frontend\/module\/(business|customers|finance|operations|settings|workbench)\//.test(name)) hasPageTest = true;
      }
      for (const parent of parents.get(file) ?? []) queue.add(parent);
    }
    const rel = relative(resolve(root, "frontend"), entry).split(sep).join("/");
    if (!hasTest || ((changes.has(rel) || /\.css$|Page\.tsx$/.test(rel)) && !hasPageTest)) return null;
  }
  return suites;
}
