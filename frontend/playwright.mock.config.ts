import { availableParallelism, freemem, loadavg } from "node:os";
import { defineConfig, devices } from "@playwright/test";

// 独立静态站点，无 API 代理、开发库连接或后端进程。
const port = Number(process.env.ERP_E2E_FRONTEND_PORT ?? 5182);
const baseURL = "http://127.0.0.1:" + port;
process.env.ERP_E2E_API_BASE = baseURL + "/api";

export function mockWorkers(cpus: number, load: number, memory: number) {
  // 后台任务繁忙、内存紧张或无法确认资源时保持串行。
  return cpus >= 4 && load >= 0 && load < cpus * 2 && memory >= 768 * 1024 ** 2 ? 2 : 1;
}

// 仅选测器的 --list 可以收集两类用例；实际执行始终限定界面标签。
const inventory = process.argv.includes("--list") && process.env.ERP_E2E_INVENTORY === "1";

export default defineConfig({
  testDir: process.env.ERP_UI_AUDIT === "1" ? "../tests/ui" : "../tests/e2e",
  timeout: 60000,
  updateSnapshots: "none",
  expect: { timeout: 15000 },
  workers: mockWorkers(availableParallelism(), loadavg()[0], freemem()),
  fullyParallel: true,
  metadata: { offlineUI: true },
  reporter: "list",
  use: { baseURL, serviceWorkers: "block" },
  projects: process.env.ERP_UI_PORTABLE === "1" ? [
    {name:"firefox",grep:/@portable\b/,use:devices["Desktop Firefox"]},
    {name:"webkit",grep:/@portable\b/,use:devices["Desktop Safari"]},
  ] : [{ name: "chromium", grep: inventory ? undefined : /@mock-ui\b/, use: devices["Desktop Chrome"] }],
  webServer: {
    command: "node scripts/testing/mock-build.mjs " + port,
    stdout: "pipe",
    url: baseURL,
    stderr: "pipe",
    reuseExistingServer: false,
    timeout: 180000,
  },
});
