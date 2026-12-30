/**
 * 按变更选测组件与页面，目录级发布计划保留区域映射。
 * 与后端 `run_regression.py changed`（按 git 变更自动选分组）语义对齐，补齐前端缺口。
 *
 * 三档测试体系（2026-11-02 何一裁决）：
 *   ①单元测试  test:unit     = vitest --project=fast（纯逻辑、无 DOM、秒级）
 *   ②板块测试  test:panel    = 手填区域；test:changed = 自动从 git 变更推断区域
 *   ③全量档   test:ci       = 全量（含 deep），手动 full_suite / 发版收口跑
 *
 * 用法：
 *   node scripts/testing/test-changed.mjs                # 按 git 变更自动跑对应区域
 *   node scripts/testing/test-changed.mjs --list         # 只打印将执行的命令，不跑
 *   node scripts/testing/test-changed.mjs --ci           # 纯后端逻辑跳过，接口或未知范围全量
 *   node scripts/testing/test-changed.mjs -- --reporter=dot   # 「--」之后原样透传 vitest
 *
 * CI（frontend-gate）通过 TEST_CHANGED_PATHS 注入本次 commit diff 作为变更源：
 * checkout 后工作区恒为干净，靠 git status 会误判成「无前端变更」。
 * 本地发布通过 TEST_CHANGED_PATHS_FILE 传入完整的 UTF-8 JSON 路径数组。
 *
 * 选档规则（2026-11-04 起测试家在仓库根 tests/frontend/）：
 *   - 变更落在 `frontend/src/<domain>/` → 按反向导入追踪测试，显式目录按区域
 *   - 变更落在 `tests/frontend/**`       → 已存在的测试文件只跑该文件；删除或非测试文件变更跑所在区域
 *   - 变更落在 `tests/fixtures|config/`  → 夹具/配置影响全部用例，运行完整前端测试
 *   - 本地已登记的列表组件 → 共享用例和依赖该组件的测试；其他公共层、壳层和 CI 共享变更 → 完整前端测试
 *   - 变更落在分层/构建配置（vitest.config.ts、scripts/testing/test-*.mjs、vite.config.ts、
 *     tsconfig*.json、package.json）→ 分层本身变了，运行完整前端测试
 *   - 变更落在仓库根的 package.json、package-lock.json 或 patches/ → 运行完整前端测试
 *   - 无前端/测试变更                → 直接退出 0
 *
 * 按区域选测依赖映射中声明的跨域使用方；无法判断影响范围时运行完整前端测试。
 *
 * 约束：禁裸 npx（项目纪律），直接调用本地 node_modules/.bin/vitest。
 */
import { quickTests, releaseWorkflowTest, smokeTests } from "./test-layers.mjs";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = resolve(FRONTEND, "..");
const KINDS = ["unit", "module"];

/** 这些路径一变，分层/构建前提就变了，按区域选测没有意义。 */
const STRUCTURAL = new Set([
  "package.json",
  "vitest.config.ts",
  "vite.config.ts",
  "scripts/loginStylesPlugin.ts",
  "scripts/bootAssetsPlugin.ts",
  "tsconfig.json",
  "tsconfig.app.json",
  "tsconfig.node.json",
  "scripts/testing/test-layers.mjs",
  "scripts/testing/typecheck.mjs",
  "scripts/testing/test-panel.mjs",
  "scripts/testing/test-changed.mjs",
  "scripts/testing/shared-ui-impact.mjs",
  "scripts/testing/test-full-sharded.mjs",
]);
const isWorkspaceDependencyChange = (path) =>
  path === "package.json" || path === "package-lock.json" || path.startsWith("patches/");

/** src 目录 → 区域。新增 src 目录必须在此登记，否则该目录的改动会被判成「未落在业务板块内」。 */
const SRC_DOMAIN_TO_REGION = {
  app: "workbench",
  business: "business",
  orders: "business",
  stocks: "business",
  installments: "business",
  "customer-center": "customers",
  customers: "customers",
  workbench: "workbench",
  pools: "finance",
  finance: ["business", "finance"],
  rebates: "finance",
  reporting: "operations",
  operations: "operations",
  imports: "operations",
  "field-definitions": "settings",
  settings: "settings",
  users: "settings",
  policy: "settings",
  shared: "shared",
  auth: "system",
  audit: "system",
  attachments: "system",
  notifications: "system",
};

/** 这些 src 目录被全站依赖，改动必须放大到完整前端测试。 */
const BOOT_ENTRIES = new Set(["index.html", "public/boot-recovery.js", "public/sw.js"]);
const BOOT_TEST = "tests/frontend/unit/shared/ServiceWorker.test.ts";
const GLOBAL_DOMAINS = new Set(["app", "shared"]);

const raw = process.argv.slice(2);
const daily = raw[0] === "--daily";
if (daily) raw.shift();
const sep = raw.indexOf("--");
const head = sep >= 0 ? raw.slice(0, sep) : raw;
const passthrough = daily ? raw.filter(arg => !["--list", "-l"].includes(arg)) : sep >= 0 ? raw.slice(sep + 1) : [];
const listOnly = head.includes("--list") || head.includes("-l");
const ci = head.includes("--ci") || process.env.CI === "true";
const unknownFlags = head.filter((arg) => !["--list", "-l", "--ci", "--help"].includes(arg));

if (head.includes("--help")) {
  console.log(
    [
      "用法：node scripts/testing/test-changed.mjs [--daily] [--list] [--ci] [-- <额外 vitest 参数>]",
      "",
      "--daily 运行核心冒烟，缺省按 git 工作区变更自动选择测试文件或区域。",
      "可通过 TEST_CHANGED_PATHS_FILE 指定 UTF-8 JSON 路径数组文件，或通过 TEST_CHANGED_PATHS 指定逗号分隔的路径。",
      "共享 UI 按引用关系选测，无法证明覆盖范围或涉及全局配置时执行完整前端测试。",
      "--ci 始终覆盖发布契约，文档或空变更同时运行 quick 测试。",
    ].join("\n"),
  );
  process.exit(0);
}

if (!daily && unknownFlags.length > 0) {
  console.error(`未知参数：${unknownFlags.join(", ")}（本脚本不接受手填区域，请用 test:panel）`);
  process.exit(1);
}

/** `git status --short` 的路径列：重命名同时检查原路径，避免遗漏被移除的公共入口。 */
function changedPaths() {
  // `TEST_CHANGED_PATHS`（逗号分隔，仓库根相对路径）两种合法来源：
  //   ① 本地自测/演练：显式喂路径，验证「无变更 / 选区域 / 降级」三条分支；
  //   ② GitHub Actions：CI checkout 后 git status 恒为空，由 frontend-gate 计算
  //      commit diff 并注入，否则会误判成「无前端变更」而跳过全部测试。
  // 本地正常使用时不要设置，以免绕开真实 git 状态。
  const file = process.env.TEST_CHANGED_PATHS_FILE;
  const override = process.env.TEST_CHANGED_PATHS;
  if (file !== undefined) {
    if (override !== undefined) {
      throw new Error("TEST_CHANGED_PATHS_FILE 与 TEST_CHANGED_PATHS 只能指定一个");
    }
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
    const paths = JSON.parse(contents);
    // 发布计划用末尾的斜杠表示整个目录，交给既有区域映射处理。
    if (!Array.isArray(paths) || paths.length === 0 || paths.some((path) =>
      typeof path !== "string" || path.includes("\0") ||
      (path.endsWith("/") ? path.slice(0, -1) : path).split("/").some(part => ["", ".", ".."].includes(part)),
    )) {
      throw new Error("TEST_CHANGED_PATHS_FILE 必须包含非空的仓库相对路径 JSON 数组");
    }
    return paths;
  }
  if (override !== undefined) {
    return override
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean);
  }
  const out = execFileSync("git", ["-C", REPO, "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { encoding: "utf8" });
  const entries = out.split("\0");
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item) continue;
    paths.push(item.slice(3));
    if (/[RC]/.test(item.slice(0, 2))) paths.push(entries[++i]);
  }
  return paths;
}

/** 仓库根相对路径（tests/… 与 frontend/… 同一坐标系）。 */
const uiDocument = path => /^docs\/UI设计\/.*\.png$/i.test(path) || /^docs\/UI设计(?:规范(?:变更记录)?|\/[^/]+)\.md$/.test(path);
let repoChanges;
try {
  repoChanges = daily ? [] : changedPaths().filter((path) =>
    uiDocument(path) || path.startsWith("frontend/") || path.startsWith("backend/") || path.startsWith("tests/") || isWorkspaceDependencyChange(path),
  );
} catch (error) {
  console.error(`无法读取变更路径：${error.message}`);
  process.exit(1);
}

if (repoChanges.length === 0 && !ci && !daily) {
  console.log("未发现前端/测试变更，无需跑前端测试。");
  process.exit(0);
}

const browserAudit = path => /^frontend\/scripts\/ui\/ux-[^/]+\.mjs$/.test(path);
const uiChanged = repoChanges.some(path =>
  /^tests\/e2e\/support\/ui-(?:matrix|runtime|data|mock)\.ts$/.test(path) || path === "frontend/playwright.mock.config.ts" ||
  path === "tests/fixtures/shared/ui/sections.json" ||
  /^frontend\/(src|H5)\/.*\.(css|tsx)$/.test(path) || /^frontend\/scripts\/ui\/[^/]+\.mjs$/.test(path)
  || /^frontend\/H5\/shared\/hooks\/useH5(?:Modal)?Viewport\.ts$/.test(path)
  || /^tests\/ui\/system\/smoke\.spec\.ts-snapshots\/.+\.png$/.test(path)
  || /^frontend\/src\/shared\/ui\/toolbar\/(?:toolbarSizes\.json|toolbarSelectionWidth\.ts)$/.test(path)
  || /^frontend\/(src|H5)\/shared\/ui\/.*\.ts$/.test(path)
  || path === "frontend/src/app/useCenterReturn.ts"
  || path === "frontend/src/shared/hooks/useOverlayFocusReturn.ts"
  || path === "frontend/src/shared/forms/fixedFormPurposes.json" || path === "tests/ui/system/smoke.spec.ts");
const regions = new Set();
const changedTests = new Set();
const sharedChanges = new Set();
const sources = new Set();
let needsSmoke = daily;
let checkStyles = uiChanged;
let globalReason = null;

for (const path of repoChanges) {
  if (path.split("/").includes("..")) {
    globalReason = "路径范围无效";
    break;
  }
  if (path.startsWith("backend/")) {
    if (!/^backend\/app\/(business|customers|finance|operations|settings|workbench)\//.test(path)
        || /\/(auth|users|roles?|permissions?|routers?|schemas?|api)\/|\/[^/]*(router|schema|contract|permission|openapi|_api)[^/]*\.py$|\/api\.py$/i.test(path)) {
      globalReason = path + "（后端接口契约或全站依赖）";
      break;
    }
    continue;
  }
  if (isWorkspaceDependencyChange(path)) {
    globalReason = `${path}（工作区依赖变更）`;
    break;
  }
  const inFrontend = path.startsWith("frontend/");
  const rel = inFrontend ? path.slice("frontend/".length) : path;

  // 测试基建：夹具与配置改动影响全部用例，收窄必漏。
  if (!inFrontend && /^tests\/(fixtures|config)\//.test(path)) {
    globalReason = `${path}（测试基建变更，影响全部用例）`;
    break;
  }

  // 已存在的测试文件自身只需跑该文件；删除的测试及区域内辅助文件保留原有区域选测。
  if (!inFrontend && path.startsWith("tests/frontend/")) {
    const parts = path.split("/"); // tests / frontend / <kind> / <区域> / file
    const region = parts[3];
    if (!region || !KINDS.includes(parts[2]) || !existsSync(resolve(REPO, "tests/frontend", parts[2], region))) {
      globalReason = path + "（无法确定测试归属）";
      break;
    }
    if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(path) && existsSync(resolve(REPO, path))) {
      changedTests.add(path);
    } else {
      regions.add(region);
    }
    continue;
  }

  if (!inFrontend) continue;

  // 启动文件位于 src 外，单独修改时也要验证离线回退和重试上限。
  if (BOOT_ENTRIES.has(rel)) {
    if (!existsSync(resolve(REPO, BOOT_TEST))) {
      globalReason = `${BOOT_TEST} 不存在，无法定位启动恢复测试`;
      break;
    }
    changedTests.add(BOOT_TEST);
    continue;
  }
  if (browserAudit(path)) {
    changedTests.add("tests/frontend/unit/system/ui-guards.test.ts");
    continue;
  }
  if (/^scripts\/ui\/[^/]+\.mjs$/.test(rel)) {
    checkStyles = true;
    changedTests.add("tests/frontend/unit/system/ui-guards.test.ts");
    continue;
  }
  if (STRUCTURAL.has(rel) || rel.startsWith("scripts/testing/")) {
    globalReason = `${rel}（分层/构建配置变更）`;
    break;
  }
  if (rel === "H5/VERSION") continue;
  if (rel.endsWith(".css")) checkStyles = true;
  if (!rel.startsWith("src/") && !rel.startsWith("H5/")) {
    globalReason = rel + "（未登记的前端入口）";
    break;
  }
  if (/\/(?:auth|users|roles?|permissions?|security)(?:[./_]|$)/i.test(rel)
      || /^(?:src|H5)\/(?:business\/shared\/forms|finance\/shared)\//.test(rel)) {
    globalReason = rel + "（登录、权限或共享表单）";
    break;
  }
  const domain = rel.split("/")[1];
  if (!domain) { globalReason = "无法定位前端模块"; break; }
  if (domain === "shared" && (!ci || /^(src|H5)\/shared\/ui\//.test(rel))) {
    sharedChanges.add(rel);
    continue;
  }
  if (GLOBAL_DOMAINS.has(domain)) {
    globalReason = `${rel}（全站依赖，按区域选测会漏）`;
    break;
  }
  const region = SRC_DOMAIN_TO_REGION[domain];
  if (!region) {
    globalReason = `src/${domain}/（未登记区域的 src 目录，按区域选测会漏）`;
    break;
  }
  if (rel.endsWith("/") && !existsSync(resolve(FRONTEND, rel))) {
    globalReason = rel + "（目录不存在）";
    break;
  }
  if (rel.endsWith("/")) {
    for (const name of Array.isArray(region) ? region : [region]) regions.add(name);
    needsSmoke = true;
  } else {
    sources.add(rel);
    if (/(?:Page|Panel)\.tsx$/.test(rel)) needsSmoke = true;
  }
}

if (!globalReason && (sharedChanges.size || sources.size)) {
  try {
    const { sharedUiImpact } = await import("./shared-ui-impact.mjs");
    const suites = sharedUiImpact(REPO, sharedChanges, sources, ci);
    if (!suites) globalReason = "无法追踪到可靠的页面或组件测试";
    else for (const suite of suites) changedTests.add(suite);
  } catch (error) {
    globalReason = `公共组件依赖解析失败：${error.message}`;
  }
}

if (needsSmoke && !globalReason) {
  for (const file of smokeTests) {
    if (!existsSync(resolve(REPO, file))) throw new Error("缺少核心冒烟文件 " + file);
    changedTests.add(file);
  }
}
if (repoChanges.some(path => uiDocument(path) || ["frontend/scripts/ui/guard_rules.mjs", "frontend/src/shared/ui/toolbar/toolbarSizes.json", "frontend/scripts/ui/standards.mjs", "frontend/scripts/ui/standard_docs.mjs"].includes(path))) {
  if (listOnly) console.log("将执行：npm run guard:docs");
  else execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "guard:docs"], { cwd: FRONTEND, stdio: "inherit" });
}
if (checkStyles) {
  if (listOnly) console.log("将执行：npm run guard");
  else execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "guard"], { cwd: FRONTEND, stdio: "inherit" });
}

// 本地开发自动巡检，发布仅执行核心浏览器用例。
if (uiChanged && process.env.ERP_RELEASE_GATE !== "1") {
  const args = ["run", "test:ui:audit", "--", "--update-snapshots=none", "--retries=0", "--output=../outputs/ui-boundary-check"];
  if (ci) console.log("UI 巡检独立运行，发布门禁仅选核心规格");
  else if (listOnly) console.log("将执行：npm " + args.join(" "));
  else execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: FRONTEND, stdio: "inherit" });
}

/** 区域 → 实际要跑的目录（unit/module 两层，存在才跑）。 */
const targetsOf = (names) =>
  names.flatMap((name) =>
    KINDS.map((kind) => `tests/frontend/${kind}/${name}`).filter((rel) => existsSync(resolve(REPO, rel))),
  );

// 依赖提升到仓库根（npm workspaces）：frontend/node_modules 不再存在，bin 在根上。
const BIN_NAME = process.platform === "win32" ? "vitest.cmd" : "vitest";
const bin = [resolve(REPO, "node_modules/.bin", BIN_NAME), resolve(FRONTEND, "node_modules/.bin", BIN_NAME)]
  .find((candidate) => existsSync(candidate));
if (!bin) {
  console.error("找不到 vitest 可执行文件：先在仓库根执行 npm ci");
  process.exit(2);
}

const runNpm = (script, label, reason) => {
  if (listOnly) {
    console.log(`${reason}\n将执行：npm run ${script}`);
    process.exit(0);
  }
  console.log(`${reason}，运行 ${label}。`);
  const child = spawn("npm", ["run", script, ...(passthrough.length ? ["--", ...passthrough] : [])], {
    cwd: FRONTEND,
    stdio: "inherit",
    env: process.env,
  });
  child.on("error", (error) => {
    console.error(`无法启动 ${label}：${error.message}`);
    process.exit(1);
  });
  child.on("close", (code, signal) => {
    if (signal) {
      console.error(`${label} 被信号 ${signal} 终止`);
      process.exit(1);
    }
    process.exit(code ?? 1);
  });
};

// 完整测试已含发布契约。选测加入同一批目标，由 Set 和区域目录统一去重。
if (!globalReason && head.includes("--ci") && !daily) {
  if (regions.size === 0 && changedTests.size === 0) {
    if (repoChanges.some(path => path.startsWith("backend/"))) {
      console.log("无需跑板块测试，仅核对发布契约。");
    } else {
      for (const file of quickTests) changedTests.add(file);
    }
  }
  if (!existsSync(resolve(REPO, releaseWorkflowTest))) throw new Error("缺少发布契约测试 " + releaseWorkflowTest);
  changedTests.add(releaseWorkflowTest);
}

if (globalReason) {
  runNpm("test:full:all", "完整前端测试", globalReason);
} else if (ci && !repoChanges.some(path => path.startsWith("backend/")) && regions.size === 0 && changedTests.size === 0) {
  runNpm("test:quick", "quick 测试", "无可定位的前端变更");
} else if (regions.size === 0 && changedTests.size === 0) {
  console.log(
    `前端变更未落在测试可定位的区域（${repoChanges.slice(0, 5).join(", ")}${repoChanges.length > 5 ? " …" : ""}），无需跑板块测试。`,
  );
  process.exit(0);
} else {
  const selected = [...regions].sort();
  const regionTargets = targetsOf(selected);
  const testTargets = [...changedTests].sort().filter((file) =>
    !regionTargets.some((directory) => file.startsWith(`${directory}/`)),
  );
  const targets = [...regionTargets, ...testTargets];
  let pending = targets;
  if (!listOnly && process.env.HEIJIN_COMMIT_WARMUP === "1" && process.env.HEIJIN_WEB_REPORT &&
      process.env.HEIJIN_WEB_EXPECTED) {
    pending = JSON.parse(process.env.HEIJIN_WEB_EXPECTED);
    if (!Array.isArray(pending) || !pending.length || pending.some(file =>
      !targets.some(target => file === target || file.startsWith(target.replace(/\/$/, "") + "/")))) {
      throw new Error("预热补测文件超出本次选测范围");
    }
  }
  const args = ["run", ...(daily ? ["--project=quick"] : []), ...pending, ...passthrough];
  console.log(`按变更选中测试：${targets.join(" ")}`);
  if (listOnly) {
    console.log(`\n将执行：${bin} ${args.join(" ")}`);
    process.exit(0);
  }
  const child = spawn(bin, args, { cwd: FRONTEND, stdio: "inherit", env: process.env });
  child.on("error", (error) => {
    console.error(`无法启动 vitest：${error.message}`);
    process.exit(1);
  });
  child.on("close", (code, signal) => {
    if (signal) {
      console.error(`vitest 被信号 ${signal} 终止`);
      process.exit(1);
    }
    process.exit(code ?? 1);
  });
}
