import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, loadEnv, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { bootAssetsPlugin } from "./scripts/bootAssetsPlugin";
import { fileURLToPath } from "node:url";
import { versionHistoryPlugin } from "./scripts/versionHistoryPlugin";
import { loginStylesPlugin } from "./scripts/loginStylesPlugin";

// 临时构建也要保留安装包下载。APFS 克隆允许单独修改产物，避免每次重复写入安装包。
function clonePublicAssets(): Plugin {
  let source = "";
  return {
    name: "clone-public-assets",
    apply: "build",
    configResolved(config) {
      if (!config.publicDir || !config.build.copyPublicDir) return;
      source = config.publicDir;
      config.build.copyPublicDir = false;
    },
    generateBundle(options, _bundle, isWrite) {
      if (!source || !isWrite || !options.dir) return;
      const dest = resolve(options.dir);
      const entries = readdirSync(source).map(name => resolve(source, name));
      if (!entries.length) return;
      mkdirSync(dest, { recursive: true });
      try {
        execFileSync("/bin/cp", ["-cRL", ...entries, dest]);
      } catch {
        // 跨卷或文件系统不支持克隆时，仍生成自包含的普通副本。
        cpSync(source, dest, { recursive: true, dereference: true });
      }
    },
  };
}

// 与 vitest.config.ts 保持同一套别名定义。两处分叉会让「测试能解析、构建不能」
// 或反之，且症状是运行期才暴露。
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// 登录后外壳与多个中心共同使用的小样式，合并请求但不提前加载业务页样式。
const shellStyles = new Set([
  "src/shared/ui/HelpHint.css",
  "src/app/version_update/VersionUpdateNotice.css",
  "src/shared/ui/TeamSwitcher.css",
  "src/shared/ui/modals/OverlayTitle.css",
  "src/shared/ui/lists/ListPanelCard.css",
  "src/shared/ui/filters/ListFilterToggle.css",
  "src/shared/ui/charts/ChartLegend.css",
  "H5/shared/ui/H5Disclosure.css",
  "H5/shared/ui/H5Navigation.css",
  "H5/shared/ui/H5ReportLayout.css",
].map(path => normalizePath(here(path))));

// 台账首屏的零散样式按公共控件和业务详情分别合并，其他中心无需加载台账专用样式。
const listStyles = new Set([
  "src/shared/ui/BusinessPeriodPicker.css",
  "src/shared/ui/CopyableValue.css",
  "src/shared/ui/TimeOrderControl.css",
  "src/shared/ui/game_icon/GameIcon.css",
  "src/shared/ui/details/DesktopDetailFields.css",
  "src/shared/ui/details/DetailSectionHeading.css",
  "src/shared/ui/details/DetailTable.css",
  "H5/shared/ui/H5Detail/H5DetailTable.css",
  "H5/shared/ui/H5Actions.css",
  "H5/shared/ui/H5PullToRefresh.css",
  "H5/shared/ui/H5CardList.css",
  "H5/shared/ui/H5DetailPage.css",
].map(path => normalizePath(here(path))));
// 登记表单的凭据、操作人与摘要控件在订单及库存共用。
const registrationStyles = new Set([
  "src/shared/forms/evidence/AccountEvidenceVideo.css",
  "src/shared/forms/evidence/EvidenceAdd.css",
  "src/shared/forms/ResponsibleEmployeeSelect.css",
  "src/shared/ui/modals/desktop/RegistrationSummary.css",
  "src/finance/shared/AmountCountSummary.css",
].map(path => normalizePath(here(path))));
const ledgerStyles = new Set([
  "H5/business/shared/order_detail/H5LedgerSummary.css",
  "src/business/shared/BusinessLedger.css",
  "src/business/shared/order_detail/OrderDetailDialog.css",
  "src/business/shared/cancellation/InventoryCancellationDialog.css",
  "H5/business/H5Business.css",
].map(path => normalizePath(here(path))));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const backendPort =
    process.env.VITE_BACKEND_PORT
    ?? process.env.ERP_E2E_BACKEND_PORT
    ?? env.VITE_BACKEND_PORT
    ?? env.ERP_E2E_BACKEND_PORT
    ?? "8123";

  // dev（server）与 preview 共用同一套 /api 代理：E2E 用 preview 模式（见
  // playwright.config.ts），若只在 server 段配代理，preview 会连不上后端。
  const apiProxy = {
    "/api/workbench/weibo/commands/login-stream": {
      target: `http://127.0.0.1:${backendPort}`, ws: true, changeOrigin: false,
    },
    "/api": {
      target: `http://127.0.0.1:${backendPort}`,
      changeOrigin: true,
    },
  };

  // E2E 走 `vite build --mode e2e` + preview：preview 是 production 构建产物，
  // import.meta.env.DEV 在 build 时恒为 false，但 E2E 依赖 DEV 真值走零登录直通
  // （session.tsx:108 的 authenticated 默认 import.meta.env.DEV）。故 e2e 模式强制
  // define DEV 为 true，仅作用于 E2E 构建，不影响 development / production 构建。
  const define = mode === "e2e" ? { "import.meta.env.DEV": "true" } : {};

  return {
    plugins: [
      process.platform === "darwin" && mode !== "guest" && clonePublicAssets(),
      mode !== "guest" && loginStylesPlugin(),
      mode !== "guest" && bootAssetsPlugin(here("./public/boot-recovery.js")),
      mode === "guest" && {
        name: "guest-no-release-history",
        resolveId(id) { return id === "virtual:version-history" ? "\0guest-history" : null; },
        load(id) { return id === "\0guest-history" ? "export default {publishedVersions:[],currentCandidate:null}" : null; },
      },
      mode !== "guest" && versionHistoryPlugin(here("../docs/版本管理.md"), here("../VERSION")),
      react(),
      mode !== "guest" && {
        name: "verify-weibo-page",
        apply: "build",
        generateBundle(_, bundle) {
          // E2E 构建会打开 DEV，正式构建也必须实际包含铺货页面。
          const page = "/src/workbench/weibo_publisher/WeiboPublisherPage.tsx";
          const included = Object.values(bundle).some(chunk => chunk.type === "chunk"
            && Object.entries(chunk.modules).some(([id, mod]) => id.endsWith(page) && mod.renderedLength > 0));
          if (!included) this.error("构建产物缺少微博铺货页面，请检查工作台路由。");
        },
      },
    ],
    define,
    resolve: {
      alias: { "@h5": here("./H5"), "@": here("./src") },
    },
    // 页面从局域网地址打开时，浏览器会将直连 127.0.0.1 视为跨网络请求。
    // 开发时统一走同源路径，由 Vite 在本机转发到后端，避免 CORS/PNA 拦截。
    server: {
      host: "0.0.0.0",
      proxy: apiProxy,
    },
    // preview 段代理与 server 完全一致：E2E 走 `vite build + vite preview` 时，
    // 前端的 /api 请求须同样转发到本套 E2E 后端端口（8124）。
    preview: {
      host: "0.0.0.0",
      proxy: apiProxy,
    },
    ...(mode === "guest" ? { base: "/experience/", publicDir: false as const } : {}),
    build: {
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        input: mode === "guest" ? here("./guest.html") : { app: here("./index.html"), guest: here("./guest.html") },
        output: {
          // 保留库存直达的小分包合并。阈值过大时游戏资料会和订单编辑合包，工作台随之加载整套表格。
          experimentalMinChunkSize: mode === "guest" ? 0 : 8_000,
          // React 运行时独立缓存。让 Rollup 按实际引用拆分 antd 和 rc 依赖，
          // 避免登录入口预加载业务组件，也避免手工拆分循环依赖。
          manualChunks(id) {
            // 防止小分包合并把版本历史带回订单、库存等首屏的静态依赖。
            if (id === "\0virtual:version-history") return "release-history";
            if (mode !== "guest" && id.endsWith("/src/app/bootProfile.ts")) return "boot-profile";
            if (mode !== "guest" && shellStyles.has(id)) return "shell-ui";
            if (mode !== "guest" && listStyles.has(id)) return "list-ui";
            if (mode !== "guest" && registrationStyles.has(id)) return "registration-ui";
            if (mode !== "guest" && ledgerStyles.has(id)) return "ledger-ui";
            if (!id.includes("node_modules")) return undefined;
            if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) {
              return "react";
            }
            return undefined;
          },
        },
      },
    },
  };
});
