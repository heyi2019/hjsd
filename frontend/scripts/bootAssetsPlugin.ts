import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

export function bootAssetsPlugin(recoveryPath: string): Plugin {
  let recoveryAsset: string;
  return {
    name: "preload-boot-assets",
    apply: "build",
    // 离线页仍使用 public 下的固定地址。在线入口随文件内容更新缓存键。
    buildStart() {
      this.addWatchFile(recoveryPath);
      recoveryAsset = this.emitFile({ type: "asset", name: "boot-recovery.js", source: readFileSync(recoveryPath) });
    },
    generateBundle() {
      recoveryAsset = this.getFileName(recoveryAsset);
    },
    // 生产 CSP 只允许同源脚本。恢复监听仍先执行，入口和样式提前下载。
    transformIndexHtml(html, { bundle }) {
      const entry = html.match(/<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"/)?.[1];
      const style = html.match(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)"/)?.[1];
      if (!entry || !style) return html;
      const boot = '<script src="/boot-recovery.js"></script>';
      if (!html.includes(boot)) return html;
      const dependencies = /<link rel="modulepreload" crossorigin href="\/assets\/[^"]+\.js">/g;
      // 只预取当前直达页和外壳的静态依赖。大包和动态弹窗仍由应用按需加载。
      const initial = new Set([entry, ...(html.match(dependencies) ?? []).map(tag => tag.match(/href="([^"]+)"/)?.[1])]);
      const pages = {
        funds: ["finance/FinancePage.tsx"],
        customers: ["customers/CustomersPage.tsx"],
        workbench: ["workbench/WorkbenchPage.tsx"],
        ledger: ["business/OrdersPage.tsx", "business/orders/ledger/OrdersLedgerPanel.tsx", "business/orders/ledger/query/ledgerEntry.ts"],
        inventory: ["business/OrdersPage.tsx", "business/inventory/InventoryPanel.tsx", "shared/prefetch/businessData.ts"],
      };
      const modules = new Map<string, string>();
      for (const chunk of Object.values(bundle ?? {})) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          const path = id.split("/src/")[1];
          if (path) modules.set(path, chunk.fileName);
        }
      }
      const hints = Object.entries(pages).map(([key, paths]) => {
        const sizes = new Map<string, number>();
        function collect(file: string) {
          const chunk = bundle?.[file];
          if (chunk?.type !== "chunk" || sizes.has(file) || initial.has("/" + file)) return;
          sizes.set(file, Buffer.byteLength(chunk.code));
          chunk.imports.forEach(collect);
        }
        const entries = new Set<string>();
        for (const path of ["app/SignedInShell.tsx", ...paths]) {
          const file = modules.get(path);
          if (!file) continue;
          collect(file);
          if (key === "workbench" && sizes.has(file)) {
            entries.add(file);
            const chunk = bundle?.[file];
            if (chunk?.type !== "chunk") continue;
            for (const css of chunk.viteMetadata?.importedCss ?? []) {
              const asset = bundle?.[css];
              if (asset?.type !== "asset" || "/" + css === style) continue;
              entries.add(css);
              sizes.set(css, Buffer.byteLength(asset.source));
            }
          }
        }
        // 首屏入口及其样式优先。依赖小文件较多时，不能挤掉外壳与工作台本身。
        const assets: string[] = [];
        let remaining = 320 * 1024;
        for (const [file, bytes] of [...sizes].sort(([a, x], [b, y]) =>
          Number(entries.has(b)) - Number(entries.has(a)) || x - y)) {
          if (assets.length >= 20) break;
          if (bytes > 64 * 1024 || bytes > remaining) continue;
          assets.push("/" + file);
          remaining -= bytes;
        }
        // 双端工作台共用首屏依赖预算，弱网和节流模式由启动脚本降级。
        if (key === "workbench" && assets.length) {
          const extra: string[] = [];
          remaining += 256 * 1024;
          for (const file of [...sizes.keys()]) {
            const chunk = bundle?.[file];
            if (chunk?.type !== "chunk") continue;
            for (const css of chunk.viteMetadata?.importedCss ?? []) {
              const asset = bundle?.[css];
              if (asset?.type === "asset" && !html.includes(`href="/${css}"`)) sizes.set(css, Buffer.byteLength(asset.source));
            }
          }
          for (const [file, bytes] of sizes) {
            if (assets.includes("/" + file) || bytes > 128 * 1024 || bytes > remaining) continue;
            extra.push("/" + file);
            remaining -= bytes;
            if (assets.length + extra.length >= 40) break;
          }
          return ` data-workbench="${assets.join(" ")}" data-workbench-extra="${extra.join(" ")}"`;
        }
        return assets.length ? ` data-${key}="${assets.join(" ")}"` : "";
      }).join("");
      // 先安装恢复监听，再让身份模块与 React 并行。入口静态引用同一 URL，不会执行两次。
      const profile = modules.get("app/bootProfile.ts");
      const profileUrl = profile && initial.has("/" + profile) ? "/" + profile : undefined;
      // 先声明入口必需的静态依赖，避免恢复脚本插入的路由预取排在 React 前面。
      const entryDependencies = (html.match(dependencies) ?? []).filter(tag =>
        !profileUrl || !tag.includes(`href="${profileUrl}"`));
      return html.replace(dependencies, "").replace(boot, () => [
        // 身份脚本没有 React 依赖，先排入下载队列。仍在恢复监听安装后执行。
        ...(profileUrl
          ? [`<link rel="modulepreload" crossorigin href="${profileUrl}" fetchpriority="high">`] : []),
        `<link rel="modulepreload" crossorigin href="${entry}" fetchpriority="high">`,
        `<link rel="preload" as="style" crossorigin href="${style}">`,
        ...entryDependencies,
        `<script src="/${recoveryAsset}" fetchpriority="high"${hints}></script>`,
        ...(profileUrl ? [`<script async type="module" crossorigin src="${profileUrl}" fetchpriority="high"></script>`] : []),
      ].join("\n    "));
    },
  };
}
