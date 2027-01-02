/** 按 TypeScript 反向依赖选择页面与组件测试。无法追踪时交由调用方回退全量。 */
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import { createHash } from "node:crypto";
import ts from "typescript";

// 模块初始化和钩子始终共享。仅将局部、非导出的函数体分给实际引用它们的回调。
export function caseInputs(source, callbacks) {
  const hash = value => createHash("sha256").update(value).digest("hex");
  const helpers = new Map();
  for (const node of source.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.name || !node.body || node.modifiers?.some(
      mod => mod.kind !== ts.SyntaxKind.AsyncKeyword)) continue;
    if (helpers.has(node.name.text)) return null;
    helpers.set(node.name.text, node.body);
  }
  const masks = new Set([...callbacks, ...helpers.values()]);
  const references = node => {
    const names = new Set();
    function visit(child) {
      if (child !== node && masks.has(child)) return;
      if (ts.isIdentifier(child) && helpers.has(child.text) &&
          !(ts.isFunctionDeclaration(child.parent) && child.parent.name === child)) names.add(child.text);
      ts.forEachChild(child, visit);
    }
    visit(node);
    for (const name of names) ts.forEachChild(helpers.get(name), visit);
    return [...names].sort().map(name => [name, helpers.get(name).getText(source)]);
  };
  let common = "", offset = 0;
  for (const node of [...masks].sort((a, b) => a.pos - b.pos)) {
    if (node.pos < offset) return null;
    common += source.text.slice(offset, node.getStart(source)) + "\0";
    offset = node.end;
  }
  common += source.text.slice(offset);
  const shared = references(source);
  return {
    common: hash(shared.length ? JSON.stringify([common, shared]) : common),
    bodies: callbacks.map(node => {
      const refs = references(node);
      return hash(refs.length ? JSON.stringify([node.getText(source), refs]) : node.getText(source));
    }),
  };
}

// 动态声明和重名用例交给运行器整文件核验。
export function testBodies(name, text) {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length || /\beval\s*\(/.test(text)) return null;
  const cases = new Map();
  let invalid = false;
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        ["it", "test"].includes(node.expression.text) && ts.isExpressionStatement(node.parent)) {
      const [title, fn] = node.arguments;
      if (!title || !ts.isStringLiteral(title) || !fn || !ts.isArrowFunction(fn) ||
          cases.has(title.text) || node.arguments.length !== 2) invalid = true;
      else cases.set(title.text, fn);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (invalid || !cases.size) return null;
  const split = caseInputs(source, [...cases.values()]);
  if (!split) return null;
  return { common: split.common, cases: Object.fromEntries([...cases.keys()].map((key, i) => [key, split.bodies[i]])) };
}

const cardSuite = "tests/frontend/module/shared/ui/lists/ListPanelCard.test.tsx";
const atomSuite = "tests/frontend/module/shared/ui/ui.atoms.test.tsx";
const listSources = new Set([
  "src/shared/ui/lists/ListCard.tsx",
  "src/shared/ui/lists/ListPanelCard.tsx",
  "src/shared/ui/filters/ListFilterToggle.tsx",
  "src/shared/ui/toolbar/ListFilterBar.tsx",
  "src/shared/ui/toolbar/useListFilterExpansion.ts",
  "src/shared/ui/toolbar/DesktopToolbar.tsx",
  "H5/shared/ui/H5PeriodFilterBar.tsx",
]);
// CSS 可由 A 组件导入，B 页面直接使用类名。保留导入链并补齐这些隐式消费者。
function styleClasses(text, business) {
  const names = new Set();
  const sheet = postcss.parse(text);
  sheet.walkAtRules(rule => {
    if (!["media", "container", "supports"].includes(rule.name)) throw new Error("全局样式依赖");
  });
  sheet.walkRules(rule => {
    for (const selector of rule.selectors) {
      // 嵌套直接子节点仍受父规则约束，父选择器会单独校验。
      if (business && rule.parent.type === "rule" && /^&\s*>\s*[^&+~]+$/.test(selector) && !selector.includes(":global(")) continue;
      const scoped = business ? selector.trim().replace(/^(?:\.[\w-]+\s+)+(?=\.[\w-]+(?:$|[\s:>]))/, "") : selector.trim();
      const anchor = /^\.([a-zA-Z_][\w-]*)(?=[.\s:#\[>]|$)/.exec(scoped);
      if (!anchor || /[+~]|:global\(/.test(selector)) throw new Error("无法限定样式范围");
      names.add(anchor[1]);
    }
  });
  return names;
}

const businessShared = /^frontend\/(src|H5)\/(finance\/shared|business\/shared\/forms)\/[\w/-]+\.(tsx?|css)$/;
const proofComponent = /^frontend\/src\/(business\/shared\/forms\/EvidenceImagesField|finance\/shared\/ProofGallery)\.(css|tsx)$/;

function addStyleConsumers(root, paths, parents, originals) {
  const styles = paths.filter(path =>
    (businessShared.test(path) && path.endsWith(".css") && !proofComponent.test(path)) || /^frontend\/(src|H5)\/shared\/ui\/.+\.css$/.test(path));
  const classes = new Map();
  // 打开提示与全站加载器共用样式表，局部动画选测仍须覆盖直接使用类名的页面。
  const modal = "frontend/src/shared/ui/modals/ModalLoading.tsx";
  if (paths.includes(modal)) classes.set("opening-status", new Set([resolve(root, modal)]));
  if (!styles.length && !classes.size) return;
  for (const path of styles) {
    const file = resolve(root, path);
    if (!parents.has(file)) throw new Error("未找到样式导入");
    for (const text of [readFileSync(file, "utf8"), originals[path] ?? ""]) {
      for (const name of styleClasses(text, businessShared.test(path))) {
        if (!classes.has(name)) classes.set(name, new Set());
        classes.get(name).add(file);
      }
    }
  }
  if (!classes.size) throw new Error("找不到局部选择器");
  const frontend = resolve(root, "frontend") + sep;
  for (const file of parents.keys()) {
    if (!/\.tsx?$/.test(file) || !file.startsWith(frontend)) continue;
    const text = readFileSync(file, "utf8");
    for (const [name, entries] of classes) {
      if (text.includes(name) || text.includes(name.split("--")[0] + "--${")) {
        for (const entry of entries) if (entry !== file) parents.get(entry).add(file);
      }
    }
  }
}

function reverseImports(root, unresolved) {
  const frontend = resolve(root, "frontend");
  const config = ts.readConfigFile(resolve(frontend, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error("无法读取前端配置");
  const { options, fileNames, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, frontend);
  if (errors.length) throw new Error("无法解析前端配置");
  const cache = ts.createModuleResolutionCache(frontend, x => x, options);
  const parents = new Map();
  for (const file of fileNames) {
    if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    if (!parents.has(file)) parents.set(file, new Set());
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    if (source.parseDiagnostics.length) throw new Error("源码语法错误：" + file);
    function visit(node) {
      if (ts.isCallExpression(node) && (node.expression.getText(source) === "import.meta.glob"
          || node.expression.getText(source) === "require")) throw new Error("存在未追踪的模块加载：" + file);
      let target;
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        target = node.moduleReference.expression;
      }
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) target = node.argument.literal;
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
  // Map 迭代会继续处理刚发现的间接依赖。每个样式文件只解析一次。
  for (const file of parents.keys()) {
    if (!file.endsWith(".css") || !existsSync(file)) continue;
    postcss.parse(readFileSync(file, "utf8"), { from: file }).walkAtRules("import", rule => {
      const match = /^["'](\.{1,2}\/[^"']+\.css)["']$/.exec(rule.params);
      if (!match) {
        if (!/^["']antd\/dist\/reset\.css["']$/.test(rule.params)) unresolved?.add(file);
        return;
      }
      const child = resolve(dirname(file), match[1]);
      if (!child.startsWith(frontend + sep)) { unresolved?.add(file); return; }
      if (!parents.has(child)) parents.set(child, new Set());
      parents.get(child).add(file);
    });
  }
  return parents;
}

const businessFile = /^frontend\/(src|H5)\/(business|customers|finance|operations|settings|workbench)\//;
const sensitive = /\/(auth|users|roles?|permissions?|security|PermissionButton|MoneyInput|TeamSwitcher)(?:[./_]|$)/i;

// 导航容器是所有板块的共同上游。继续向上收集组件测试，但不把路由表中的兄弟页面算作消费者。
export function sharedConsumers(root, paths, parents = reverseImports(root), originals = {}) {
  try { addStyleConsumers(root, paths, parents, originals); } catch { return null; }
  const files = new Set(), tests = new Set();
  for (const path of paths) {
    const proof = proofComponent.test(path);
    if ((!businessShared.test(path) && !/^frontend\/(src|H5)\/shared\/ui\/[\w/-]+\.(tsx?|css)$/.test(path)) || path.endsWith(".d.ts")) return null;
    const entry = resolve(root, path);
    if (!existsSync(entry) || !lstatSync(entry).isFile()) return null;
    const owner = entry.replace(/\.css$/, ".tsx");
    const queue = new Set([entry]);
    if (proof && path.endsWith(".css")) {
      // 仅允许凭证局部选择器。新增全局规则或额外样式依赖时回退。
      const local = path.endsWith("ProofGallery.css") ? /^\.proof-gallery(?:__|\b)/ : /\.(fund-proof|purchase-proof|account-evidence-field)\b/;
      const css = postcss.parse(readFileSync(entry, "utf8"));
      let safe = true;
      css.walkAtRules(rule => { if (!["media", "container"].includes(rule.name)) safe = false; });
      css.walkRules(rule => {
        let parent = rule.parent;
        while (parent.type === "atrule") parent = parent.parent;
        if (parent.type === "root" && !rule.selectors.every(selector => local.test(selector))) safe = false;
      });
      if (!safe) return null;
      if (!parents.get(entry)?.has(owner)) return null;
      queue.add(owner);
    }
    const direct = new Set();
    for (const file of queue) {
      const name = relative(root, file).split(sep).join("/");
      if (name.startsWith("tests/")) continue;
      if (businessShared.test(path) && name !== path && proofComponent.test(name)) {
        for (const parent of parents.get(file) ?? []) queue.add(parent);
        continue;
      }
      if (sensitive.test(name)) return null;
      if (name !== path && !(proof && file === owner) && !/^frontend\/(src|H5)\/shared\/ui\//.test(name)) {
        if (name !== "frontend/H5/app/MyPage.tsx" && !businessFile.test(name)) return null;
        direct.add(file);
        files.add(name);
        continue;
      }
      for (const parent of parents.get(file) ?? []) queue.add(parent);
    }
    if (!direct.size) return null;
    // 每个分支必须独立可达页面测试，避免某个消费者有测试而掩盖另一个未覆盖的分支。
    for (const consumer of direct) {
      const area = relative(resolve(root, "frontend"), consumer).split(sep)[1];
      const domain = area === "app" ? "system" : area;
      let covered = false;
      const upstream = new Set([consumer]);
      for (const file of upstream) {
        const name = relative(root, file).split(sep).join("/");
        if (name.startsWith("tests/frontend/module/" + domain + "/") && /\.(test|spec)\.tsx?$/.test(name)) covered = true;
        // 资金收支弹窗由订单和库存调用，其直接交互测试归属订单模块。
        if (businessShared.test(path) && consumer === resolve(root, "frontend/src/finance/cashflow/CashflowModal.tsx")
            && name === "tests/frontend/module/business/orders/OrdersPage.cashflow.test.tsx") covered = true;
        // 追踪跨板块复用及二次封装，遇到应用外壳后只沿另一路收集测试。
        if (area !== "app" && file !== consumer && (/^frontend\/(src|H5)\/app\//.test(name) || name === "frontend/src/main.tsx")) continue;
        if (area !== "app" && businessFile.test(name)) {
          if (sensitive.test(name)) return null;
          if (name.split("/")[2] !== area || /Page\.tsx$/.test(name)) {
            files.add(name);
            direct.add(file);
          }
        }
        for (const parent of parents.get(file) ?? []) upstream.add(parent);
      }
      if (!covered) return null;
    }
    const all = new Set([entry]);
    for (const file of all) {
      const name = relative(root, file).split(sep).join("/");
      // 预加载器引用多个板块，调用它的页面不会因此渲染其他板块的组件。
      if (name === "frontend/src/app/pagePrefetch.ts") continue;
      if (/^tests\/frontend\/.*\.(test|spec)\.tsx?$/.test(name)) tests.add(name);
      for (const parent of parents.get(file) ?? []) all.add(parent);
    }
  }
  return files.size && tests.size ? { consumers: [...files].sort(), tests: [...tests].sort() } : null;
}

// 区分「需要观察业务源码」与「可能读取仓库工具或文档」。只豁免能定位的静态资源。
function readsExternalInputs(text) {
  const remaining = text
    .replace(/\breadFileSync\(\s*resolve\(\s*(?:root|process\.cwd\(\))\s*,\s*["'](?:frontend\/[\w/-]+\.css|public\/[\w/-]+\.js|index\.html)["']\s*\)\s*,\s*["']utf8["']\s*\)/g, "")
    .replace(/(?:const\s+\{\s*readFileSync\s*\}\s*=\s*await\s+import\(["'](?:node:)?fs["']\)|import\s+\{\s*readFileSync\s*\}\s+from\s+["'](?:node:)?fs["'])/g, "")
    .replace(/(?:^|\/)VERSION\?raw/g, "");
  return /["'](?:node:)?(?:fs|child_process|worker_threads)(?:\/|["'])|\breadFileSync|import\.meta\.glob|\?raw|["'\x60](?:\.\.\/)*(?:docs|scripts\/ops|tests\/backend|scripts\/testing)\//.test(remaining);
}

// 这四份已核验源码中的时钟只用于 TTL、耗时和诊断。源码变化即撤回豁免，
// 不影响测试文件、公共初始化、其他依赖的自然日判定，也不省略源码指纹。
const elapsedOnly = new Map([
  ["frontend/src/shared/api/getCache.ts", "72af912268e736428dad733712b7cc4cb562a24a33343c1fab40838a33378670"],
  ["frontend/src/shared/api/sessionCounts.ts", "af790884be6172b4c9d30652529254f8e061d4c14ef60326c859da86c826a2dd"],
  ["frontend/src/shared/api/writeDraft.ts", "c7a14d6ab54e50ec0f6d5b4153096ed5bbc3f921480f144727c472b7b40fe351"],
  ["frontend/src/shared/api/connectionDiagnostics.ts", "a27d8c6f19e53f27d509794d19d0870743aeceeeea71605a8cb44ac5e450fc3e"],
]);

// 仅按静态可追踪的依赖允许跨日复用。时间戳用作唯一后缀时不依赖自然日。
function readsCalendar(text) {
  let source = text.replace(/\$\{Date\.now\(\)\}/g, "");
  const suffix = /\bconst\s+suffix\s*=\s*Date\.now\(\);/;
  if (!/\bsuffix\b/.test(source.replace(suffix, "").replace(/\$\{suffix\}/g, ""))) {
    source = source.replace(suffix, "");
  }
  return /\b(?:Date\s*\.\s*now|today\w*|currentDate\w*|now_second|setSystemTime|setFixedTime|Temporal\.Now)\b/i.test(source)
    || /\b(?:Date|dayjs|moment)\s*\(\s*\)/.test(source);
}

function browserCalendar(root, names) {
  const results = {};
  const sources = new Map();
  function source(path) {
    if (!sources.has(path)) {
      const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
      if (file.parseDiagnostics.length) throw Error(path);
      sources.set(path, file);
    }
    return sources.get(path);
  }
  for (const name of names) {
    const main = resolve(root, name);
    const files = new Set([main]);
    const lines = [];
    let unsafe = false;
    for (const path of files) {
      const file = source(path);
      let common = "", offset = 0;
      function visit(node) {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          const target = node.moduleSpecifier?.text;
          if (target?.startsWith(".")) {
            const base = resolve(dirname(path), target);
            const dep = [base + ".ts", base + ".tsx", resolve(base, "index.ts")].find(p => existsSync(p));
            if (dep) files.add(dep);
            else unsafe = true;
          } else if (target && !target.startsWith("node:") && target !== "@playwright/test") unsafe = true;
        }
        if (path === main && ts.isCallExpression(node) && node.expression.getText(file) === "test") {
          const body = node.arguments.at(-1);
          if (body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
            common += file.text.slice(offset, body.getStart(file));
            offset = body.end;
            const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
            if (readsCalendar(body.getText(file))) lines.push(line);
            return;
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
      if (readsCalendar(common + file.text.slice(offset)) || /\b(?:import|require)\s*\(/.test(file.text)) unsafe = true;
    }
    if (!unsafe) results[name] = lines;
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(3);
  if (args[0] === "--warm-case-calendar") {
    process.stdout.write(JSON.stringify(browserCalendar(process.argv[2], JSON.parse(readFileSync(0, "utf8")))));
  } else if (args[0] === "--warm-dependencies") {
    const root = resolve(process.argv[2]);
    const graph = new Map();
    // 未解析的样式导入、运行时读取和动态 mock 不允许缩小样式影响范围。
    const unresolved = new Set();
    const styleReaders = new Set();
    const broad = new Set();
    const dynamic = new Set();
    const external = new Set();
    const fixtureMocks = new Set();
    const clocks = new Set(), calendarFree = [], auditReaders = new Set(), auditTests = [];
    for (const [child, parents] of reverseImports(root, unresolved)) {
      const name = relative(root, child);
      if (!graph.has(name)) graph.set(name, []);
      if (/\.tsx?$/.test(child)) {
        const text = readFileSync(child, "utf8");
        if (readsCalendar(text) && (!elapsedOnly.has(name)
            || elapsedOnly.get(name) !== createHash("sha256").update(text).digest("hex"))) clocks.add(name);
        if (/\bAUDIT_ACTION_LABEL\b/.test(text) && !name.endsWith("/shared/lib/labels.ts")) auditReaders.add(name);
        if (readsExternalInputs(text)) external.add(name);
        if (/\b(?:vi|vitest)\s*\.\s*(?:mock|doMock|importActual|importMock|unmock)\s*\(\s*["'`][^"'`]*fixtures\//.test(text)) fixtureMocks.add(name);
        if (/readFileSync|import\.meta\.glob|\.css\?/.test(text)) styleReaders.add(name);
        if (/vi\.(?:doMock|mock|importActual)\s*\(\s*[^"'\s]/.test(text)) dynamic.add(name);
        if (/(?:["'](?:node:)?fs|readFile|import\.meta\.glob|\?raw|vi\.(?:doMock|mock|importActual)\s*\(\s*[^"'\s])/.test(text)) broad.add(name);
      } else if (!child.endsWith(".css") && !child.endsWith(".json")) {
        external.add(name);
      }
      for (const parent of parents) {
        const path = relative(root, parent);
        if (!graph.has(path)) graph.set(path, []);
        graph.get(path).push(name);
      }
    }
    const closure = entries => {
      const files = new Set(entries);
      for (const file of files) for (const dep of graph.get(file) ?? []) files.add(dep);
      return files;
    };
    const setup = closure([...graph.keys()].filter(p => p.startsWith("tests/config/")));
    const local = [...graph.keys()].filter(p => !setup.has(p) && !sensitive.test(p) &&
      ((businessFile.test(p) && /(?<!\.d)\.tsx?$/.test(p)) || /^tests\/frontend\/.*\.(test|spec)\.tsx?$/.test(p)));
    // 初始化夹具仍在所有文件的公共输入内。读盘、动态引用及未解析的依赖不缩小范围。
    const fixtures = [...graph.keys()].filter(p => /^tests\/fixtures\/.*(?<!\.d)\.tsx?$/.test(p) && !setup.has(p));
    const fixtureDeps = {};
    const deps = {};
    const imports = {};
    const externalTests = [];
    const styles = unresolved.size || [...setup].some(p => styleReaders.has(p) || dynamic.has(p)) ? [] : [...graph.keys()].filter(p =>
      businessFile.test(p) && p.endsWith(".css") && !setup.has(p) && !sensitive.test(p));
    const preview = ["frontend/src/shared/forms/evidence/EvidencePreview.tsx", "frontend/src/shared/hooks/useImagePreview.ts"]
      .filter(p => graph.has(p) && !setup.has(p));
    // 共享入口只按完整的静态闭包缩小。子进程、读盘和动态 mock 保留全部输入。
    const scoped = [
      "frontend/src/app/pagePrefetch.ts",
      "frontend/scripts/testing/test-layers.mjs",
      "frontend/scripts/testing/performance/report.mjs",
      "frontend/scripts/testing/performance/scenarios.mjs",
      "backend/scripts/performance_server.py",
      ".agents/skills/erp-performance-audit/SKILL.md",
    ].filter(p => !setup.has(p) && existsSync(resolve(root, p)));
    // 只收窄业务 API 叶模块。会话、权限、公共客户端和测试初始化依赖仍全局校验。
    const api = [...graph.keys()].filter(p =>
      /^frontend\/src\/shared\/api\/[\w/-]+\.api\.ts$/.test(p) &&
      !/(?:auth|session|permission|security|role|user|token|login)/i.test(p) && !setup.has(p));
    const apiDeps = {};
    const scopedDeps = {};
    const previewDeps = {};
    const styleDeps = {};
    const bodies = {};
    const sharedReader = [...setup].some(file => external.has(file));
    for (const test of JSON.parse(readFileSync(0, "utf8"))) {
      if (!graph.has(test)) throw Error("测试未纳入依赖图 " + test);
      const files = closure([test]);
      if (![...files, ...setup].some(p => clocks.has(p) || dynamic.has(p))) calendarFree.push(test);
      if ([...files, ...setup].some(p => auditReaders.has(p))) auditTests.push(test);
      if (sharedReader || [...files].some(file => external.has(file))) externalTests.push(test);
      if (!sharedReader && ![...files].some(p => styleReaders.has(p) || external.has(p) || dynamic.has(p))) {
        styleDeps[test] = styles.filter(p => files.has(p));
      }
      if (!sharedReader && ![...files].some(p => external.has(p) || dynamic.has(p) || broad.has(p))) {
        previewDeps[test] = preview.filter(p => files.has(p));
      }
      if (!sharedReader && ![...files].some(p => external.has(p) || dynamic.has(p))) {
        scopedDeps[test] = scoped.filter(p => files.has(p));
        apiDeps[test] = api.filter(p => files.has(p));
      }
      if (!sharedReader && !externalTests.includes(test)
          && ![...files, ...setup].some(p => broad.has(p) || dynamic.has(p) || fixtureMocks.has(p))) {
        fixtureDeps[test] = fixtures.filter(p => files.has(p));
      }
      const traced = local.filter(p => files.has(p));
      if (apiDeps[test] && ![...files].some(p => broad.has(p))) {
        const split = testBodies(test, readFileSync(resolve(root, test), "utf8"));
        if (split) bodies[test] = split;
      }
      if (!sharedReader && ![...files].some(p => dynamic.has(p))) imports[test] = traced;
      if ([...files].some(p => broad.has(p))) {
        deps[test] = local;
      } else {
        deps[test] = traced;
      }
    }
    process.stdout.write(JSON.stringify({ local, deps, imports, fixtures, fixtureDeps, bodies, externalTests, calendarFree, auditTests, styles, styleDeps, preview, previewDeps, scoped, scopedDeps, api, apiDeps }));
  } else if (args[0] === "--pages") {
    const { smokeTests } = await import("./test-layers.mjs");
    const suites = sharedUiImpact(process.argv[2], new Set(), new Set(args.slice(1)), true);
    if (suites) for (const test of smokeTests) suites.add(test);
    process.stdout.write(JSON.stringify(suites ? [...suites].sort() : null));
  } else {
    const originals = args[0] === "--originals" ? JSON.parse(readFileSync(0, "utf8")) : {};
    process.stdout.write(JSON.stringify(sharedConsumers(process.argv[2], args.filter(arg => arg !== "--originals"), undefined, originals)));
  }
}

export function sharedUiImpact(root, changes, sources = new Set(), strict = false) {
  const entries = new Set();
  if ([...changes].some(rel => !/^(src|H5)\/shared\/ui\/[\w/-]+\.(tsx?|css)$/.test(rel) || !existsSync(resolve(root, "frontend", rel)))) return null;
  const traced = [...changes].filter(rel => strict || !listSources.has(rel));
  const parents = reverseImports(root);
  const scope = traced.length ? sharedConsumers(root, traced.map(rel => "frontend/" + rel), parents) : null;
  if (traced.length && !scope) return null;
  for (const rel of changes) {
    if (traced.includes(rel)) continue;
    if (!existsSync(resolve(root, "frontend", rel))) return null;
    entries.add(resolve(root, "frontend", rel));
  }
  for (const rel of sources) {
    const path = resolve(root, "frontend", rel);
    if (!existsSync(path) || !/\.(tsx?|css)$/.test(rel) || rel.endsWith(".d.ts")) return null;
    entries.add(path);
  }
  const suites = new Set(scope?.tests);
  if ([...changes].some(rel => listSources.has(rel))) suites.add(cardSuite).add(atomSuite);
  // 订单收支入账后出现在资金明细，两个页面通过后端流水关联。
  if ([...sources].some(path => path.startsWith("src/finance/cashflow/"))) {
    suites.add("tests/frontend/module/finance/cashflow/FinancePage.cashflow.test.tsx");
  }
  if ([...suites].some(file => !existsSync(resolve(root, file)))) return null;
  for (const entry of entries) {
    const rel = relative(resolve(root, "frontend"), entry).split(sep).join("/");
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
      for (const parent of parents.get(file) ?? []) {
        // 本地列表组件沿真实页面引用追踪。预取器持有整站路由表，调用它并不代表渲染了每个页面。
        if (!strict && listSources.has(rel) && name === "frontend/src/app/pageLoaders.ts"
            && parent === resolve(root, "frontend/src/app/pagePrefetch.ts")) continue;
        queue.add(parent);
      }
    }

    if (!hasTest || ((changes.has(rel) || /\.css$|Page\.tsx$/.test(rel)) && !hasPageTest)) return null;
  }
  return suites;
}
