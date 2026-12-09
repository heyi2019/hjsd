import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { parsePublishedVersionHistory } from "../src/settings/version_history/versionHistory";

const moduleId = "virtual:version-history";
const resolvedModuleId = `\0${moduleId}`;

/** 构建时只导出已确认的用户可见记录，不把发布文档全文打包进前端。 */
export function versionHistoryPlugin(documentPath: string): Plugin {
  return {
    name: "published-version-history",
    resolveId(id) {
      return id === moduleId ? resolvedModuleId : null;
    },
    load(id) {
      if (id !== resolvedModuleId) return null;
      this.addWatchFile(documentPath);
      const records = parsePublishedVersionHistory(readFileSync(documentPath, "utf8"));
      return `export default ${JSON.stringify(records)};`;
    },
    handleHotUpdate(context) {
      if (context.file !== documentPath) return;
      const entry = context.server.moduleGraph.getModuleById(resolvedModuleId);
      if (!entry) return;
      context.server.moduleGraph.invalidateModule(entry);
      return [entry];
    },
  };
}
