import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { parseCurrentVersionCandidate, parsePublishedVersionHistory } from "../src/settings/version_history/versionHistory";

const moduleId = "virtual:version-history";
const resolvedModuleId = `\0${moduleId}`;

/** 仅打包公开的更新内容；候选记录须在运行时凭发布凭据确认。 */
export function versionHistoryPlugin(documentPath: string, versionPath: string): Plugin {
  const readRecords = () => {
    const document = readFileSync(documentPath, "utf8");
    const version = readFileSync(versionPath, "utf8").trim();
    const publishedVersions = parsePublishedVersionHistory(document);
    const currentCandidate = parseCurrentVersionCandidate(document, version);
    const published = publishedVersions.find((record) => record.version === `V${version}`);
    const update = currentCandidate ?? (published && {
      version: published.version, pcVersion: published.pcVersion, h5Version: published.h5Version, highlights: published.highlights,
    }) ?? null;
    return { publishedVersions, currentCandidate, update };
  };
  return {
    name: "published-version-history",
    resolveId(id) {
      return id === moduleId ? resolvedModuleId : null;
    },
    load(id) {
      if (id !== resolvedModuleId) return null;
      this.addWatchFile(documentPath);
      this.addWatchFile(versionPath);
      const { publishedVersions, currentCandidate } = readRecords();
      const records = { publishedVersions, currentCandidate };
      return `export default ${JSON.stringify(records)};`;
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version-update.json", source: JSON.stringify(readRecords().update) });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== "/version-update.json") return next();
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify(readRecords().update));
      });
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
