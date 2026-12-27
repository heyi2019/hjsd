// 本地专项反馈，不改变 test:changed、CI 或正式发布的覆盖范围。
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "./mock-build.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => !["--fresh", "--list"].includes(arg))) throw Error("仅支持 --fresh 和 --list");
const fresh = args.includes("--fresh") || !!process.env.CI;
const cache = resolve(root, "../outputs/cancellation-checks");
const files = [
  "unit/business/orders/orderpage-helpers", "unit/business/inventory/findCancelable",
  "unit/business/inventory/inventory-logic",
].map(name => "tests/frontend/" + name + ".test.ts").concat([
  "inventory/InventoryPanel.cancel", "inventory/InventoryPanel.cancel-entry.deep",
  "inventory/InventoryPanel.mobile-navigation.deep", "inventory/InventoryPanel.write",
  "orders/OrdersPage", "orders/OrdersPage.actions", "orders/OrdersPage.installment-cancel",
  "installments/InstallmentsPanel.payment",
].map(name => "tests/frontend/module/business/" + name + ".test.tsx"));

// 避免命中 InventoryPanel 多个文件共用的“运营动作 / 退款取消 / 导出”套件标题。
const pattern = "订单台账冲销 helpers|查找可冲销买入|冲销|退回|退款(?!取消 / 导出)|(?<!退款)取消|终止分期";
const common = ["src", "H5", "scripts", "public", "index.html", "guest.html", "vite.config.ts",
  "tsconfig.json", "tsconfig.app.json", "package.json", "../package.json", "../package-lock.json",
  "../node_modules/.package-lock.json", "../patches", "../tests/fixtures", "../VERSION", "../docs/版本管理.md",
  "../desktop/workbench/weibo_publisher", ".env", ".env.local"];
const env = Object.entries(process.env).filter(([name]) =>
  /^(VITE_|VITEST|NODE_|ERP_|PLAYWRIGHT_|HEIJIN_|TZ$|LANG$|LC_|CI$)/.test(name)).sort();
const stages = [
  { name: "vitest", command: ["vitest", "run", ...files, "-t", pattern, "--reporter=json"],
    inputs: ["vitest.config.ts", "../tests/config", "../tests/frontend", ".env.test", ".env.test.local"] },
  { name: "playwright", command: ["playwright", "test", "--config", "playwright.mock.config.ts",
    "business/cancellation.spec.ts", "--reporter=json"],
    inputs: ["playwright.mock.config.ts", "../tests/e2e/support", "../tests/e2e/business/cancellation.spec.ts",
      ".env.e2e", ".env.e2e.local"] },
];
function fingerprint(stage) {
  return digest(root, [...common, ...stage.inputs], {
    node: process.version, os: process.platform, arch: process.arch, env, command: stage.command,
  });
}

function verify(stage, report) {
  if (stage.name === "vitest") {
    if (!report.success || report.numFailedTests || !report.numPassedTests) throw Error("Vitest 未全部通过");
    for (const file of files) {
      const entry = report.testResults.find(test => test.name.replaceAll("\\", "/").endsWith("/" + file));
      if (!entry?.assertionResults.some(item => item.status === "passed")) throw Error("未命中用例 " + file);
    }
    return report.numPassedTests;
  }
  const { expected, unexpected, flaky, skipped } = report.stats;
  if (expected !== 2 || unexpected || flaky || skipped || report.errors.length) throw Error("PC 或 H5 验证不完整");
  return expected;
}

const start = performance.now();
const elapsed = since => ((performance.now() - since) / 1000).toFixed(1) + "s";
if (args.includes("--list")) {
  for (const stage of stages) console.log(stage.command.join(" "));
  process.exit(0);
}
mkdirSync(cache, { recursive: true });
const keys = stages.map(fingerprint);
for (const [index, stage] of stages.entries()) {
  const since = performance.now();
  const key = keys[index];
  const marker = join(cache, stage.name + ".json");
  if (!fresh) {
    try {
      const previous = JSON.parse(readFileSync(marker, "utf8"));
      if (previous.key === key && previous.hash === digest(cache, [previous.report])) {
        const count = verify(stage, JSON.parse(readFileSync(join(cache, previous.report), "utf8")));
        console.log(stage.name, "复用通过", count, elapsed(since));
        continue;
      }
    } catch { /* 缺失、过期或不完整的证据必须实跑。 */ }
  }
  const dir = mkdtempSync(join(cache, stage.name + "-"));
  const output = join(dir, "result.json");
  const [tool, ...options] = stage.command;
  if (tool === "vitest") options.push("--outputFile=" + output);
  else options.push("--output=" + join(dir, "artifacts"));
  console.log(tool, "执行中", dir);
  writeFileSync(marker, "{}");
  const child = spawnSync(resolve(root, "../node_modules/.bin", tool), options, {
    cwd: root, stdio: "inherit", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: output },
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(tool + " 失败，报告 " + output);
  const count = verify(stage, JSON.parse(readFileSync(output, "utf8")));
  if (fingerprint(stage) !== key) throw Error("运行中输入变更，请重试");
  const report = output.slice(cache.length + 1);
  const tmp = join(dir, "pass.json");
  writeFileSync(tmp, JSON.stringify({ key, report, hash: digest(cache, [report]) }));
  renameSync(tmp, marker);
  console.log(stage.name, "实跑通过", count, elapsed(since));
}
if (stages.some((stage, i) => fingerprint(stage) !== keys[i])) throw Error("运行中输入变更，请重试");
console.log("取消退款专项通过", elapsed(start));
