/** 分层全量回归脚本：轻量层并行，重型层依次执行，平衡速度与资源占用。 */
import * as nodeModule from "node:module";
import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { execFileSync, spawn } from "node:child_process";
import { fastTests, quickTests, matchesAny } from "./test-layers.mjs";
import { runParallelJobs, watchTestProgress } from "./test-full-sharded-scheduling.mjs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
// 让分层子进程共享 Node 编译产物，不共享模块实例或测试结果。旧版 Node 沿用默认行为。
const compileCache = nodeModule.enableCompileCache?.().directory;
const activeChildren = new Set();
const stopTimers = new Map();
let interruptedBy = "";
const signalChild = (child, signal) => {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
};
const stopChild = (child) => {
  signalChild(child, "SIGTERM");
  if (!stopTimers.has(child)) {
    stopTimers.set(child, setTimeout(() => signalChild(child, "SIGKILL"), 5000));
  }
};
const waitForGroupExit = async (child) => {
  if (process.platform === "win32" || !child.pid) return;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try { process.kill(-child.pid, 0); } catch (error) {
      if (error.code === "ESRCH" || error.code === "EPERM") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  signalChild(child, "SIGKILL");
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (interruptedBy) return;
    interruptedBy = signal;
    for (const child of activeChildren) stopChild(child);
  });
}
const rawArgs = process.argv.slice(2);
const mode = rawArgs.includes("--deep-only") ? "deep-only" : rawArgs.includes("--all") ? "all" : "default";
// 模式标志不传给 vitest，其余参数（如 --reporter）原样透传。
const evidenceFlag = "--layer-evidence=";
const layerFile = rawArgs.find(arg => arg.startsWith(evidenceFlag));
const extraArgs = rawArgs.filter((arg) => arg !== "--deep-only" && arg !== "--all" && arg !== layerFile);

// fast/quick 彼此独立，使用缓冲输出并行；react/deep 保持串行，避免重型 jsdom 层争抢资源。

const testFilePattern = /\.(test|spec)\.(ts|tsx)$/;
const DEEP_PATTERN = /\.deep\.test\.(ts|tsx)$/;

const collectTestFiles = (directory, prefix) => readdirSync(directory, { withFileTypes: true })
  .flatMap((entry) => {
    const absolute = join(directory, entry.name);
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return collectTestFiles(absolute, relative);
    return testFilePattern.test(entry.name) ? [relative] : [];
  });

// 唯一测试根：仓库根 tests/frontend/（2026-11-04 起组件测试与纯逻辑测试都在这里，
// 包内 src/ 与 frontend/tests/ 已清空，见 tests/README.md）。
// 前缀必须是「相对仓库根」的路径，与 test-layers.mjs 的 glob、vitest root 同一基准；
// 扫错根的后果不是报错，而是文件「既不在 fast 也不在 react」——分层统计永远自洽，
// 但它们再也不会被 test:full 跑到。
const REPO = join(process.cwd(), "..");
const TEST_ROOTS = [
  { directory: join(REPO, "tests", "frontend"), prefix: "tests/frontend" },
];

const allTestFiles = TEST_ROOTS
  .filter(({ directory }) => existsSync(directory))
  .flatMap(({ directory, prefix }) => collectTestFiles(directory, prefix))
  .sort();
const fastFiles = allTestFiles.filter((file) => matchesAny(file, fastTests));
const quickFiles = allTestFiles.filter((file) => matchesAny(file, quickTests));
// 常规 react 层 = 既不在 fast/quick、也不是 .deep 重型用例。
const reactFiles = allTestFiles.filter(
  (file) => !fastFiles.includes(file) && !quickFiles.includes(file) && !DEEP_PATTERN.test(file),
);
// .deep 重型深度用例独立成 react-deep 项目层。
const deepFiles = allTestFiles.filter((file) => DEEP_PATTERN.test(file));

if (allTestFiles.length === 0) {
  console.error("未发现任何测试文件，检查运行目录是否为 frontend/");
  process.exit(1);
}
if (fastFiles.length === 0 || quickFiles.length === 0) {
  console.error(`分层清单与实际文件不匹配：fast=${fastFiles.length}，quick=${quickFiles.length}，请核对 scripts/testing/test-layers.mjs 与 vitest.config.ts`);
  process.exit(1);
}
// 目录在、却一条没收到 = 前缀对不上（比如此前只会静默漏跑）。
if (existsSync(TEST_ROOTS[0].directory) && !allTestFiles.some((file) => file.startsWith("tests/frontend/"))) {
  console.error("tests/frontend 存在但未收集到任何用例：核对 test-layers.mjs 与 test-full-sharded 的前缀基准（仓库根）");
  process.exit(1);
}

const layerFiles = new Map([
  ["fast", fastFiles], ["quick", quickFiles], ["react", reactFiles], ["react-deep", deepFiles],
]);

// 发布脚本已核对环境、命令与失效代次，启动时再查原件和当前收集数。
const verified = new Set();
if (layerFile) {
  if (mode !== "all" || rawArgs.length !== 2 || extraArgs.length) throw new Error("分层续跑仅接受原始全量命令");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const evidence = JSON.parse(readFileSync(layerFile.slice(evidenceFlag.length), "utf8"));
  for (const [id, proof] of Object.entries(evidence)) {
    const title = "前端分层 " + id;
    if (!layerFiles.has(id) || proof.stage !== title || proof.context.commit !== head) throw new Error("分层候选不匹配");
    const read = (key) => {
      const bytes = readFileSync(proof[key]);
      if (createHash("sha256").update(bytes).digest("hex") !== proof[key + "_sha256"]) throw new Error("分层证据已变化");
      return bytes.toString("utf8").split("\n");
    };
    const prefix = "==> " + title + " files=" + layerFiles.get(id).length + " tests=";
    const rows = read("log").filter(line => line.startsWith(prefix));
    if (!read("report").includes("| " + title + " | 通过 |") || rows.length !== 1 ||
        !/^[1-9]\d*$/.test(rows[0].slice(prefix.length))) throw new Error("分层通过记录或文件数不匹配");
    verified.add(id);
  }
}

// 单 job 超时保护：jsdom+antd 测试中偶发「waitFor 永远等不到元素」会让 worker 进程卡死，
// 若不保护会冻结整个脚本（2026-10-27 实测 test:full 卡 9 分钟无退出）。
// 用 Node 内部 setTimeout 兜底，超时时终止本层整个进程组。
// buffered=true 时把子进程输出攒起来、结束后整段带前缀打印：层间并发时 stdio:"inherit"
// 会让两层日志逐行交错，读不出哪条属于哪层（并发只用于 fast/quick，故只这两层走缓冲）。
const run = (name, args, timeoutMs = 0, { buffered = false } = {}) => new Promise((resolve, reject) => {
  if (interruptedBy) {
    reject(new Error(`${name} 因 ${interruptedBy} 中断`));
    return;
  }
  const id = args[1].slice("test:".length);
  if (verified.has(id)) {
    console.log("复用通过：" + name);
    resolve();
    return;
  }
  const childEnv = { ...process.env };
  if (continueWarmup && process.env.HEIJIN_WEB_PLAN) {
    const { hits, directory, marker } = JSON.parse(readFileSync(process.env.HEIJIN_WEB_PLAN, "utf8"));
    if (marker && existsSync(marker)) return reject(new Error("前端文件已交接"));
    const cached = new Set(hits);
    const pending = layerFiles.get(id).filter(file => !cached.has(file));
    if (!pending.length) return resolve();
    // React 项目有自己的 exclude。直接传待测文件，避免项目配置覆盖命令行排除项。
    childEnv.HEIJIN_WEB_EXPECTED = JSON.stringify(pending);
    console.log(`预热 ${id}：计划 ${pending.length}，复用 ${layerFiles.get(id).length - pending.length}`);
    delete childEnv.HEIJIN_WEB_PLAN;
    childEnv.HEIJIN_WEB_REPORT = join(directory, id + ".json");
    args = [...args, "--reporter=" + join(REPO, "frontend/scripts/testing/warm-reporter.mjs"),
      ...pending];
  }
  const child = spawn(npm, args, {
    stdio: ["ignore", "pipe", buffered ? "pipe" : "inherit"],
    env: compileCache ? { ...childEnv, NODE_COMPILE_CACHE: compileCache } : childEnv,
    detached: process.platform !== "win32",
  });
  activeChildren.add(child);
  let captured = "";
  let summary = "";
  const startedAt = performance.now();
  let timedOut = "";
  const timer = timeoutMs > 0 && watchTestProgress(timeoutMs, (reason, ms) => {
    timedOut = reason + "超时（" + ms / 1000 + "s）";
    console.error(name + " " + timedOut);
    stopChild(child);
  }, continueWarmup && id === "fast");
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    if (timer) timer.output(text);
    summary = (summary + text).slice(-4096);
    if (buffered) captured += text;
  });
  if (buffered) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text) => { captured += text; });
  } else {
    child.stdout.pipe(process.stdout, { end: false });
  }
  child.on("error", reject);
  child.on("close", async (code, signal) => {
    if (timer) timer.stop();
    if (timedOut || interruptedBy) await waitForGroupExit(child);
    if (stopTimers.has(child)) clearTimeout(stopTimers.get(child));
    stopTimers.delete(child);
    activeChildren.delete(child);
    const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
    if (captured) {
      // 只在结束时整段吐出，避免与另一层交错。
      process.stdout.write(`┌── ${name} ──\n${captured.replace(/^/gm, "│ ")}\n└── ${name} ──\n`);
    }
    if (timedOut) {
      reject(new Error(`${name} ${timedOut}，已终止进程组`));
    } else if (interruptedBy) {
      reject(new Error(`${name} 因 ${interruptedBy} 中断`));
    } else if (code === 0) {
      if (childEnv.HEIJIN_WEB_EXPECTED && !existsSync(childEnv.HEIJIN_WEB_REPORT)) {
        return reject(new Error(`${name} 缺少预热执行清单核验结果`));
      }
      const output = stripVTControlCharacters(summary);
      const files = output.match(/^[ \t]*Test Files\s+(\d+) passed \(\1\)\s*$/m);
      const tests = output.match(/^[ \t]*Tests\s+([1-9]\d*) passed \(\1\)\s*$/m);
      if (mode === "all" && !extraArgs.length && tests && files && Number(files[1]) === layerFiles.get(id)?.length) {
        console.log(`==> 前端分层 ${id} files=${files[1]} tests=${tests[1]}`);
      }
      console.log(`✓ ${name} 完成 (${elapsed}s)`);
      resolve();
    } else {
      reject(new Error(`${name} 退出：${code ?? signal}（${elapsed}s）`));
    }
  });
});

// 各层无用例进展时限。单项测试仍受 Vitest 自身超时保护。
const TIMEOUT = { fast: 60_000, quick: 150_000, react: 600_000, deep: 600_000 };

// 日常层（default / all）含 fast + quick + 常规 react；deep-only 仅 react-deep；all 再加 react-deep。
// react/deep 用 --project 触发（vitest.config.ts 单一事实源），单进程共享 transform 缓存。
const jobs = [];
if (mode !== "deep-only") {
  jobs.push(["fast", ["run", "test:fast", "--", "--reporter=dot", ...extraArgs], TIMEOUT.fast]);
  jobs.push(["quick", ["run", "test:quick", "--", "--reporter=dot", ...extraArgs], TIMEOUT.quick]);
  jobs.push([
    "react（非 deep，单进程）",
    ["run", "test:react", "--", "--retry=0", "--reporter=dot", ...extraArgs],
    TIMEOUT.react,
  ]);
}
if (mode !== "default") {
  jobs.push([
    "react-deep（.deep 重型，单进程）",
    ["run", "test:react-deep", "--", "--retry=0", "--reporter=dot", ...extraArgs],
    TIMEOUT.deep,
  ]);
}

const startedAt = performance.now();
const layerDesc = mode === "deep-only"
  ? `deep-only：react-deep ${deepFiles.length} 个 .deep 重型文件`
  : mode === "all"
    ? `全量（含 deep）：fast ${fastFiles.length} / quick ${quickFiles.length} / react ${reactFiles.length} / react-deep ${deepFiles.length}`
    : `日常（不含 deep）：fast ${fastFiles.length} / quick ${quickFiles.length} / react ${reactFiles.length}（react-deep ${deepFiles.length} 移出，由 test:full:deep 承担）`;
const continueWarmup = mode === "all" && process.env.HEIJIN_COMMIT_WARMUP === "1";
console.log(continueWarmup ? `${layerDesc}，预热各层串行` : `${layerDesc}，fast + quick 并行，react${mode === "all" ? " + react-deep" : ""} 串行`);
if (continueWarmup && process.env.HEIJIN_WEB_PLAN && verified.size) {
  const { directory } = JSON.parse(readFileSync(process.env.HEIJIN_WEB_PLAN, "utf8"));
  writeFileSync(join(directory, "layers.json"), JSON.stringify([...verified].flatMap(id => layerFiles.get(id))));
}
const failures = [];
const parallelJobs = continueWarmup || mode === "deep-only" ? [] : jobs.splice(0, 2);
if (parallelJobs.length > 0) {
  failures.push(...await runParallelJobs(parallelJobs, run));
  if (failures.length === 0) console.log("✓ fast + quick 并行完成");
}
for (const [index, [name, args, timeout]] of jobs.entries()) {
  if (interruptedBy || (failures.length > 0 && !continueWarmup)) {
    console.error(`已有测试层失败，跳过后续层：${jobs.slice(index).map(([title]) => title).join("、")}`);
    break;
  }
  try {
    await run(name, args, timeout);
  } catch (error) {
    failures.push({ name, error });
  }
}

if (failures.length > 0 || interruptedBy) {
  for (const { name, error } of failures) console.error(`${name} 失败：${error.message}`);
  process.exitCode = interruptedBy ? (interruptedBy === "SIGINT" ? 130 : 143) : 1;
} else {
  console.log(`回归通过（${mode}），总耗时 ${((performance.now() - startedAt) / 1000).toFixed(2)} 秒`);
}
