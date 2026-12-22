import { defineConfig, devices } from "@playwright/test";

// 独立静态站点，无 API 代理、开发库连接或后端进程。
const port = Number(process.env.ERP_E2E_FRONTEND_PORT ?? 5182);
const baseURL = "http://127.0.0.1:" + port;
process.env.ERP_E2E_API_BASE = baseURL + "/api";

export default defineConfig({
  testDir: "../tests/e2e",
  testMatch: /\/(visual|navigation-leaves|fallback|smoke|modal-footer|h5-modal-select|business-write|modal-messages)\.spec\.ts$/,
  timeout: 60000,
  expect: { timeout: 15000 },
  workers: 1,
  metadata: { offlineUI: true },
  reporter: "list",
  use: { baseURL, serviceWorkers: "block" },
  projects: [{ name: "chromium", grep: /@mock-ui\b/, use: devices["Desktop Chrome"] }],
  webServer: {
    command: "VITE_API_BASE=/api npx vite build --mode e2e --outDir ../outputs/mock-ui-build && " +
      `node --input-type=module -e "import { preview } from 'vite'; await preview({ configFile: false, ` +
      `build: { outDir: '../outputs/mock-ui-build' }, preview: { host: '127.0.0.1', port: ${port}, strictPort: true } })"`,
    url: baseURL,
    stderr: "ignore",
    reuseExistingServer: false,
    timeout: 180000,
  },
});
