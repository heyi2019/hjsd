import { experienceChecks } from "./experience.mjs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { centers, sweep } from "./scenarios.mjs";
import { gaps } from "./coverage.mjs";
import { publish } from "./publish.mjs";
import { policy } from "./metrics.mjs";
import { analyze, report } from "./report.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const { values } = parseArgs({ options: {
  rounds: { type: "string", default: "1" }, centers: { type: "string", default: Object.keys(centers).join(",") },
  lag: { type: "string", default: "0" }, out: { type: "string" }, baseline: { type: "string" },
  dist: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("node frontend/scripts/testing/performance/audit.mjs [--rounds 1] [--centers business,funds] [--lag 300] [--out 新目录] [--baseline 上轮/audit.json] [--dist 已构建目录]");
  process.exit(0);
}
const rounds = Number(values.rounds), lag = Number(values.lag);
const targets = [...new Set(values.centers.split(","))];
if (!Number.isSafeInteger(rounds) || rounds < 1 || !Number.isSafeInteger(lag) || lag < 0 || lag > 5000 ||
    targets.some(id => !Object.hasOwn(centers, id))) throw Error("请检查轮数、板块或延迟参数");
const baseline = values.baseline && JSON.parse(await readFile(resolve(values.baseline), "utf8"));
const pages = process.env.ERP_PERFORMANCE_GATE === "1" ? JSON.parse(process.env.ERP_GATE_PAGES ?? "{}") : {};
const config = { ...(process.env.ERP_PERFORMANCE_GATE === "1" ? { isolated: true, serial: process.env.ERP_PERF_SERIAL === "1" } : {}), ...(Object.keys(pages).length ? { pages } : {}), version: 4, policy, rounds, lag, targets };
if (baseline && JSON.stringify(baseline.config) !== JSON.stringify(config)) throw Error("基线的版本、轮数、延迟和板块顺序必须一致");
const out = resolve(values.out ?? `outputs/performance/${Date.now()}`);
const dist = values.dist && resolve(values.dist);
const front = resolve(root, "frontend");
const python = process.env.ERP_AUDIT_PYTHON || "/Users/aries/Applications/Python_3.13/bin/python3";
const secret = randomBytes(32).toString("hex");
await mkdir(resolve(out, ".."), { recursive: true });
await mkdir(out);
const buildDir = process.env.ERP_PERFORMANCE_GATE === "1" && process.env.ERP_GATE_BUILD_DIR;
const temp = await mkdtemp(resolve(tmpdir(), "erp-audit-"));
const rows = [], samples = [];
let server, api, browser;
try {
  if (buildDir && !dist) await mkdir(buildDir);
  if (!dist) await build({ root: front, define: { "import.meta.env.VITE_API_BASE": JSON.stringify("/api") }, logLevel: "error", build: { outDir: buildDir || temp, emptyOutDir: false } });
  const dir = dist || buildDir || temp;
  await readFile(resolve(dir, "index.html"));
  server = await preview({ configFile: false, root: front, build: { outDir: dir },
    preview: { host: "127.0.0.1", port: 0, open: false }, logLevel: "error" });
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  api = spawn(python, ["scripts/performance_server.py"], {
    cwd: resolve(root, "backend"), stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ERP_AUDIT_KEY: secret,
      PYTHONPATH: [resolve(root, "dependencies/python313-runtime"), resolve(root, "backend")].join(":") },
  });
  const startup = new Promise((accept, reject) => {
    api.once("error", reject);
    api.once("exit", () => reject(Error("本机数据库探针已退出")));
    createInterface({ input: api.stdout }).on("line", line => {
      if (/^AUDIT_PORT=\d+$/.test(line)) accept("http://127.0.0.1:" + line.split("=")[1]);
    });
  });
  const options = { variants: rounds > 1 ? new Map() : null, targets, pages, lag, origin, secret, api: await startup };
  browser = await chromium.launch();
  for (let round = 1; round <= rounds; round++) {
    const run = mobile => sweep(browser, options, mobile, round, rows, samples);
    if (config.serial) {
      await run(false);
      await run(true);
    } else await Promise.all([false, true].map(run));
    console.log(`第 ${round}/${rounds} 轮，累计 ${rows.length} 次观察`);
    const missing = gaps(rows, { ...config, rounds: round });
    const { pages: observations, requests } = analyze(rows);
    const results = [...observations, ...requests].map(({ row, request, ...result }) => result);
    results.push(...experienceChecks(samples, { ...config, rounds: round }));
    const diagnostics = results.filter(r => r.warnings.length || (r.metric === "api" && r.excess > 0));
    const evidence = { config, sampledAt: new Date().toISOString(), rows, samples, results, diagnostics, missing };
    await writeFile(resolve(out, "audit.json"), JSON.stringify(evidence, null, 2));
    await writeFile(resolve(out, "report.md"), report(rows, baseline?.rows, { ...config, rounds: round }, samples) +
      (missing.length ? "\n## 缺测\n\n" + missing.join("、") + "\n" : ""));
    const historical = process.env.ERP_GATE_HISTORICAL === "1" && rounds > 1;
    if (missing.length || results.some(r => r.failed && !(historical && r.grade === "失败" &&
      r.warnings.every(x => ["加载提示重复","回访重现骨架","同参 GET 重复"].includes(x))))) process.exitCode = 1;
  }
  console.log(resolve(out, "report.md"));
  if (!process.exitCode && !dist && process.env.ERP_PERFORMANCE_GATE !== "1") await publish(out);
} finally {
  api?.kill();
  await browser?.close();
  if (server) await server.close();
  await rm(temp, { recursive: true, force: true });
}
