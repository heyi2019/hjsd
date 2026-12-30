import { defineConfig, devices } from "@playwright/test";

/**
 * 宜游轩 ERP 前端 E2E 配置。
 *
 * 关键约束（来自 src/app/session.tsx / AppShell.tsx / vite.config.ts）：
 *   - DEV 态（`vite` dev server）前端默认已登录（session 内 `import.meta.env.DEV`
 *     为真 → `authenticated` 默认 true），零登录直通；API 在无 token 时自动带
 *     `X-Dev-User`（默认 admin），后端据此开发态旁路鉴权。故 E2E 全部在开发态跑，
 *     无需真实账号。
 *   - 前端 API 基址由 `VITE_API_BASE` 决定（client.ts: API_BASE = VITE_API_BASE ??
 *     http://127.0.0.1:8123/api）。本配置注入 `VITE_API_BASE=/api`（同源相对路径），
 *     由 vite 代理到本套 E2E 后端端口（ERP_E2E_BACKEND_PORT=8124）——后端无 CORS 中间件，
 *     必须用同源代理而非跨域直连，否则请求被浏览器拦截。
 *
 * 数据策略：通过 npm run test:e2e 创建本次独有的临时库，成功后清理；失败时保留供排查。
 *
 * 隔离端口：8123/5173 被常驻 dev 后端/前端占用，E2E 独占 8124/5181，彻底绕开业务环境。
 * 可用环境变量覆盖：
 *   ERP_E2E_BACKEND_PORT     后端监听端口（默认 8124）
 *   ERP_E2E_FRONTEND_PORT    前端监听端口（默认 5181）
 *   ERP_E2E_SAFARI           设为 1 时使用 iPhone WebKit 执行指定规格
 */
const E2E_BACKEND_PORT = process.env.ERP_E2E_BACKEND_PORT ?? "8124";
if (process.env.HEIJIN_EPHEMERAL_E2E !== "1") {
  throw new Error("请使用 npm run test:e2e 启动，确保 E2E 使用隔离临时库。");
}
const E2E_FRONTEND_PORT = process.env.ERP_E2E_FRONTEND_PORT ?? "5181";
const E2E_FRONTEND_BASE = `http://127.0.0.1:${E2E_FRONTEND_PORT}`;
const E2E_BUILD_DIR = process.env.ERP_E2E_BUILD_DIR;
// 并行批次只准备独立副本，单独运行仍按当前源码构建。
const preparePreview = process.env.ERP_E2E_SHARED_BUILD
  ? "node scripts/testing/e2e-build.mjs stage"
  : `VITE_API_BASE=/api npx vite build --mode e2e ${E2E_BUILD_DIR ? '--outDir "$ERP_E2E_BUILD_DIR"' : ""}`;
// 真实后端联调用例（auth-login / business-write / finance-write-ui 等）的 API 基址：
// 直接打 E2E 独立后端（8124），而非常驻 dev 后端（8123），避免误连业务库。
// 必须为绝对地址——`request` 夹具不绑定 baseURL，相对路径会失败。
process.env.ERP_E2E_API_BASE = `http://127.0.0.1:${E2E_BACKEND_PORT}/api`;
process.env.ERP_E2E_BACKEND_PORT = E2E_BACKEND_PORT;
// 让本机助手子进程与浏览器使用同一前端地址，包括未显式指定端口的本地回归。
process.env.ERP_E2E_FRONTEND_PORT = E2E_FRONTEND_PORT;

export default defineConfig({
  testDir: "../tests/e2e",
  timeout: 60000,
  expect: { timeout: 15000 },
  // CI 环境自动重试 2 次（Playwright 官方 CI 推荐值）；本地跑不重试。
  retries: process.env.CI ? 2 : 0,
  // 同一分片内的写入用例共享临时库，串行执行。
  fullyParallel: false,
  workers: 1,
  // 控制台看过程，JSON 供 `backend/scripts/record_e2e_results.py` 翻译进
  // 《测试结果库/results.jsonl》——否则 E2E 跑完只在终端留痕，报告里永远显示 0 条。
  reporter: process.argv.includes("--list") ? [["list"]] : [
    ["list"],
    ["json", { outputFile: "test-results/playwright-report.json" }],
  ],
  use: {
    baseURL: E2E_FRONTEND_BASE,
    headless: true,
    // 功能回归走系统减弱动效偏好，允许单独验证默认动效。
    reducedMotion: process.env.ERP_E2E_FULL_MOTION === "1" ? "no-preference" : "reduce",
    trace: "on-first-retry",
  },
  metadata: {
    backendPort: E2E_BACKEND_PORT,
    apiBase: E2E_FRONTEND_BASE + "/api",
  },
  webServer: [
    {
      // 前端：vite build --mode e2e（vite.config.ts 在该模式 define import.meta.env.DEV=true，
      // 保留零登录直通——session.tsx 依赖 DEV 为真 → 后端开发态旁路鉴权）→ vite preview
      // 静态产物服务。相较 dev server，preview 无 per-request transform，多浏览器上下文加载
      // 无竞争，E2E 更稳。VITE_API_BASE=/api 由 preview 代理（preview.proxy）转到本套
      // E2E 后端（8124）。reuseExistingServer:false 确保每次新构建的 preview，不误复用
      // 常驻 dev server（5173）或残留实例。
      command: `ERP_E2E_BACKEND_PORT=${E2E_BACKEND_PORT} ${preparePreview} && npx vite preview ${E2E_BUILD_DIR ? '--outDir "$ERP_E2E_BUILD_DIR"' : ""} --port ${E2E_FRONTEND_PORT} --strictPort`,
      ...(process.env.ERP_E2E_NO_COLOR === "1" ? { env: { FORCE_COLOR: "0" } } : {}),
      url: E2E_FRONTEND_BASE,
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      // E2E 后端使用运行入口创建的独立临时库与 uvicorn。
      // reuseExistingServer:false 保证每次强制重启 uvicorn，避免复用错的后端实例。
      command: `ERP_E2E_BACKEND_PORT=${E2E_BACKEND_PORT} bash ../backend/scripts/e2e_backend.sh`,
      url: `http://127.0.0.1:${E2E_BACKEND_PORT}/api/auth/me`,
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
  projects: process.env.ERP_E2E_SAFARI === "1"
    ? [{ name: "safari", grep: /@core\b/, use: { ...devices["iPhone 13"] } }]
    : [{ name: "chromium", grep: /@core\b/, use: { ...devices["Desktop Chrome"] } }],
});
