import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { versionHistoryPlugin } from "./scripts/versionHistoryPlugin";
import { loginStylesPlugin } from "./scripts/loginStylesPlugin";

// 与 vitest.config.ts 保持同一套别名定义。两处分叉会让「测试能解析、构建不能」
// 或反之，且症状是运行期才暴露。
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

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
  let recoveryAsset: string;

  return {
    plugins: [
      mode !== "guest" && loginStylesPlugin(here("./src/main.tsx")),
      mode !== "guest" && {
        name: "preload-boot-assets",
        apply: "build",
        // 离线页仍使用 public 下的固定地址。在线入口随文件内容更新缓存键。
        buildStart() {
          const path = here("./public/boot-recovery.js");
          this.addWatchFile(path);
          recoveryAsset = this.emitFile({ type: "asset", name: "boot-recovery.js", source: readFileSync(path) });
        },
        generateBundle() {
          recoveryAsset = this.getFileName(recoveryAsset);
        },
        // 生产 CSP 只允许同源脚本。恢复监听仍先执行，入口和样式提前下载。
        transformIndexHtml(html) {
          const entry = html.match(/<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"/)?.[1];
          const style = html.match(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)"/)?.[1];
          if (!entry || !style) return html;
          const boot = '<script src="/boot-recovery.js"></script>';
          if (!html.includes(boot)) return html;
          const dependencies = /<link rel="modulepreload" crossorigin href="\/assets\/[^"]+\.js">/g;
          return html.replace(dependencies, "").replace(boot, () => [
            `<link rel="modulepreload" crossorigin href="${entry}" fetchpriority="high">`,
            `<link rel="preload" as="style" crossorigin href="${style}">`,
            ...(html.match(dependencies) ?? []),
            `<script src="/${recoveryAsset}" fetchpriority="high"></script>`,
          ].join("\n    "));
        },
      },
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
          // React 运行时独立缓存。让 Rollup 按实际引用拆分 antd 和 rc 依赖，
          // 避免登录入口预加载业务组件，也避免手工拆分循环依赖。
          manualChunks(id) {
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
