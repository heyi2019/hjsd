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
  };
}
