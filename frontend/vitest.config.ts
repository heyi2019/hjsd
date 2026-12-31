/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import os from "node:os";
import { fastTests, quickTests } from "./scripts/testing/test-layers.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { iconImportsPlugin } from "./scripts/testing/iconImportsPlugin";
import { versionHistoryPlugin } from "./scripts/versionHistoryPlugin";

// ESM 项目（package.json 带 "type": "module"）下 __dirname 未定义 —— 这是最常见的
// 落地失败点。若项目是 CJS（无 "type": "module"），可改回 resolve(__dirname, ...)。
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// [2026-11-04 结构变更] 前端测试全部迁到仓库根 tests/frontend/<unit|module>/<区域>/，
// 测试基建迁到 tests/fixtures（夹具/桩）与 tests/config（setup/基线）。
// 因此 vitest 的 **root 设成仓库根**，include / exclude / setupFiles 一律以仓库根为基准，
// 与 scripts/testing/test-layers.mjs、test-full-sharded.mjs、manifest-parity.test.ts 同一基准。
// 前提（缺一即挂，2026-11-04 三条对照实验实测）：
//   1) 仓库根有 node_modules（npm workspaces + --install-strategy=hoisted，已落地）
//   2) 配置必须留在本包内（挪到 /tmp 会 @vitejs/plugin-react 解析失败）
//   3) server.fs.allow 必须放开到仓库根，否则包外文件被 Vite 白名单拦
const REPO = path.resolve(here(".."));
const SRC = here("./src");

// React 包含替换 window.location 等需要原生全局对象的测试，保留独立线程。
// deep 复用线程，在独立 VM 上下文执行各文件。两层仍按顺序执行。
// 提交预热各层依次执行，每层最多使用两个 worker。
const warmup = process.env.HEIJIN_COMMIT_WARMUP === "1";
const localParallel = !process.env.CI && os.availableParallelism() >= 8;
const deepPattern = "tests/frontend/**/*.deep.test.{ts,tsx}";
const componentPool = {
  setupFiles: ["tests/config/setup.ts"],
  pool: "threads" as const,
  minWorkers: 1,
};
const heavyLayers = [
  {
    name: "react",
    sequence: { groupOrder: 3 },
    include: ["tests/frontend/**/*.{test,spec}.{ts,tsx}"],
    exclude: ["**/node_modules/**", "**/dist/**", ...fastTests, ...quickTests, deepPattern],
    maxWorkers: warmup ? 2 : localParallel ? 6 : 4,
  },
  {
    name: "react-deep",
    pool: "vmThreads" as const,
    sequence: { groupOrder: 4 },
    include: [deepPattern],
    maxWorkers: warmup ? 2 : localParallel ? 4 : 2,
    retry: 0,
  },
];

// Antd v5 + jsdom reliable test config.
// Three settings are mandatory (see SKILL.md):
//   1. resolve.mainFields forces antd ESM build (antd/es) instead of CJS (antd/lib)
//   2. resolve.alias stubs rc-motion / rc-resize-observer with zero-motion stand-ins
//   3. test.server.deps.inline true -> Vite handles CJS->ESM interop (stubs not dropped)
// fast/quick 清单与 scripts/testing/test-full-sharded.mjs 共用单一事实源（scripts/testing/test-layers.mjs），
// 严禁在本文件另写一份（2026-10-27 实锤：两处漂移致分片脚本 exit 1、test:full 长期不可用）。


export default defineConfig({
  root: REPO,
  plugins: [versionHistoryPlugin(here("../docs/版本管理.md"), here("../VERSION")), react(), iconImportsPlugin()],
  // Never inherit a developer machine's .env.local API address in jsdom.
  define: { "import.meta.env.VITE_API_BASE": JSON.stringify("http://127.0.0.1:8123/api") },
  resolve: {
    mainFields: ["module", "jsnext:main", "jsnext"],
    alias: {
      // `@` 指向生产源码、`@fixtures` 指向测试基建，两者是测试文件模块定位的**唯一基准**：
      // import 与 vi.mock 都写别名，测试文件搬到任何位置都不会失效。相对路径的真正危险不是
      // 「解析失败」（那会显式报错），而是「搬家后仍解析到某个存在的文件」——mock 不报错却没
      // 命中被测模块，测试改用真实现，保护静默消失。存量相对路径已于 2026-11-04 清零，
      // 由 unit/system/mock-specifier.test.ts 守着不再新增。
      // 与 @ant-design/* 不冲突：alias 匹配规则是「全等」或「前缀 + '/'」，
      // `@ant-design/icons` 不以 `@/` 开头，不会被 `@` 吃掉。
      "@fixtures": path.join(REPO, "tests", "fixtures"),
      "@": SRC,
      "@h5": here("./H5"),
      "rc-motion": path.join(REPO, "tests", "fixtures", "shared", "ui", "motion-stub.tsx"),
      "rc-resize-observer": path.join(REPO, "tests", "fixtures", "shared", "ui", "resize-observer-stub.tsx"),
    },
  },
  test: {
    ...(warmup && process.env.HEIJIN_VITEST_CASES ? { runner: here("./scripts/testing/warm-case-runner.mjs") } : {}),
    environment: "jsdom",
    globals: true,
    // 提交预检的 node_modules 链接到主工作区。隔离模块缓存，避免并行运行时互相清空。
    fsModuleCachePath: warmup ? path.join(REPO, "outputs", "vitest-cache") : undefined,
    // 单个用例超时放宽：写路径重型用例（大量 userEvent 交互 + antd Modal）临界耗时较长，
    // 资源紧张时易被拖超；给 60s 余量避免偶发误判。
    testTimeout: 60000,
    // 重试 1 次：消除重型用例在机器负载波动下的偶发超时（重跑即过），真失败两次仍暴露。
    retry: 1,
    server: {
      fs: {
        // 测试文件在包外（仓库根 tests/），必须显式放开，否则 /@fs/... 被白名单拦。
        allow: [REPO],
      },
      deps: {
        // [2026-10-20 实测更正] 旧注释把失败归因于「esbuild 预打包不应用 resolve.alias、inline 非
        // true 即触发优化器崩溃」——该归因错误。真实机制：Vitest 5.0.3 的 esbuild 优化器默认完全关闭
        // （deps.optimizer.ssr.enabled ??= false，resolveOptimizerConfig 返回 disabled），
        // server.deps.inline 只决定「外部化（node 原生 import）还是内联（Vite transform）」，
        // 与预打包无关。外部化的代价是 node 原生 import 绕过 resolve.alias 与 vi.mock。
        // 内联依赖以确保 alias 桩与 vi.mock 对 antd 子路径生效。
        // 唯一例外是 Node 代理模块：其 npm 包缺少 sourcemap 源码，且不参与 UI 桩或 mock。
        // 已实测并否决的两条路（勿再试）：
        //   1) 全外部化（留空/undefined）：@ant-design/cssinjs no-op 桩失效 = 丢失 aa3885a 的 5×
        //      提速来源，且 InventoryPanel.sale 等交互用例确定性失败。
        //   2) 用 theme.token.motion=false 替换 rc-motion 桩：功能可行（Modal/Tab/静态 Modal.confirm
        //      均绿），但全量反而更慢（基线 78.85s → 94~100s）：真实 rc-motion 比桩多出的 transform
        //      成本大于省下的 transitionend 等待。桩本就是最优解。
        // 注：不能写 inline:false —— matchPattern 会对 false 做 for...of，抛 TypeError。
        inline: [/node_modules\/(?!https-proxy-agent\/)/],
        external: [/node_modules\/https-proxy-agent\//],
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "fast",
          // Vitest 5 多 project 同时运行（如 `vitest run`）必须各自声明唯一 groupOrder，
          // 否则报 "Provide unique 'sequence.groupOrder' for them"。
          sequence: { groupOrder: 1 },
          include: fastTests,
          // 纯逻辑与脚本测试不需要 jsdom；浏览器行为用例在文件内显式启用 jsdom。
          environment: "node",
          setupFiles: ["tests/config/setup-fast.ts"],
          pool: "forks",
          maxWorkers: warmup ? 2 : 3,
          minWorkers: 1,
          retry: 0,
        },
      },
      {
        extends: true,
        test: {
          name: "quick",
          sequence: { groupOrder: 2 },
          include: quickTests,
          ...componentPool,
          pool: "vmThreads",
          maxWorkers: warmup ? 2 : localParallel ? 4 : 2,
          retry: 0,
        },
      },
      ...heavyLayers.map(layer => ({ extends: true as const, test: { ...componentPool, ...layer } })),
    ],
  },
});
