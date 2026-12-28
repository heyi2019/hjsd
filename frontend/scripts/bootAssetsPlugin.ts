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
        for (const path of ["app/SignedInShell.tsx", ...paths]) {
          const file = modules.get(path);
          if (file) collect(file);
        }
        const scripts: string[] = [];
        let remaining = 320 * 1024;
        for (const [file, bytes] of [...sizes].sort((a, b) => a[1] - b[1])) {
          if (scripts.length >= 20 || bytes > 64 * 1024 || bytes > remaining) break;
          scripts.push("/" + file);
          remaining -= bytes;
        }
        return scripts.length ? ` data-${key}="${scripts.join(" ")}"` : "";
      }).join("");
      return html.replace(dependencies, "").replace(boot, () => [
        `<link rel="modulepreload" crossorigin href="${entry}" fetchpriority="high">`,
        `<link rel="preload" as="style" crossorigin href="${style}">`,
        ...(html.match(dependencies) ?? []),
        `<script src="/${recoveryAsset}" fetchpriority="high"${hints}></script>`,
      ].join("\n    "));
    },
  };
}
