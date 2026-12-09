import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { parseCurrentVersionCandidate, parsePublishedVersionHistory } from "../src/settings/version_history/versionHistory";

const moduleId = "virtual:version-history";
const resolvedModuleId = `\0${moduleId}`;

/** 仅打包公开的更新内容；候选记录须在运行时凭发布凭据确认。 */
export function versionHistoryPlugin(documentPath: string, versionPath: string): Plugin {
  return {
    name: "published-version-history",
    resolveId(id) {
      return id === moduleId ? resolvedModuleId : null;
    },
    load(id) {
      if (id !== resolvedModuleId) return null;
      this.addWatchFile(documentPath);
      this.addWatchFile(versionPath);
      const document = readFileSync(documentPath, "utf8");
      const records = {
        publishedVersions: parsePublishedVersionHistory(document),
        currentCandidate: parseCurrentVersionCandidate(document, readFileSync(versionPath, "utf8")),
      };
      return `export default ${JSON.stringify(records)};`;
    },
    handleHotUpdate(context) {
      if (context.file !== documentPath && context.file !== versionPath) return;
      const entry = context.server.moduleGraph.getModuleById(resolvedModuleId);
      if (!entry) return;
      context.server.moduleGraph.invalidateModule(entry);
      return [entry];
    },
  };
}
