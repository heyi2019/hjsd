import type { ReleasePlatform } from "../../shared/api/versionHistory.api";

export interface PublishedVersionRecord {
  version: string;
  pcVersion?: string;
  h5Version: string | null;
  date: string;
  time: string;
  highlights: string[];
}

export type CurrentVersionCandidate = Pick<PublishedVersionRecord, "version" | "pcVersion" | "h5Version" | "highlights">;

/** 仅按行首标识分端。旧记录未标识时保留原文，发布凭据和已读状态仍以 ERP 版本为键。 */
export function platformRelease<T extends CurrentVersionCandidate>(record: T, platform: ReleasePlatform) {
  const scope = platform === "h5" ? "H5" : "PC";
  const label = platform === "h5"
    ? (record.h5Version ? `H5 ${record.h5Version}` : `ERP ${record.version}`)
    : `PC ${record.pcVersion ?? record.version}`;
  const highlights = record.highlights.flatMap(line => {
    const tag = line.match(/^【(PC|H5|双端共用|两端共用)】\s*/);
    if (!tag) return [line];
    if (tag[1] !== scope && !tag[1].endsWith("共用")) return [];
    const text = line.slice(tag[0].length).trim();
    return text && !/^本次(?:无独立|无共用|未)更新。?$/.test(text) ? [text] : [];
  });
  return { ...record, label, highlights };
}

function versionSections(document: string) {
  const text = document.replace(/\r\n/g, "\n");
  const history = text.split(/^## 版本发布记录[ \t]*$/m)[1]?.split(/^##\s+/m)[0];
  if (!history) return [];
  const headings = [...history.matchAll(/^### (V\d+\.\d+\.\d+)[ \t]*$/gm)];
  return headings.map((heading, index) => {
    const section = history.slice(heading.index, headings[index + 1]?.index);
    const field = (name: string) => {
      const matches = [...section.matchAll(new RegExp(`^\\*\\*${name}：\\*\\*[ \\t]*([^\\n]+)$`, "gm"))];
      return matches.length === 1 ? matches[0][1].trim() : null;
    };
    const version = heading[1];
    const rawPCVersion = field("PC 版本");
    const pcVersion = rawPCVersion && /^V\d+\.\d+\.\d+$/.test(rawPCVersion) ? rawPCVersion : undefined;
    const rawH5Version = field("H5 版本");
    const h5Version = rawH5Version && /^V\d+\.\d+\.\d+$/.test(rawH5Version) ? rawH5Version : null;
    const details = section.split(/^#### 本次更新内容[ \t]*$/m)[1]?.split(/^#{2,4}\s+|^<!-- release-commits:start -->/m)[0] ?? "";
    let scope = "";
    const highlights = details.split("\n").flatMap((line) => {
      const title = line.trim().match(/^\*\*(PC|H5|两端共用|双端共用)(?:\s*更新内容)?\*\*$/);
      if (title) scope = title[1] === "两端共用" ? "双端共用" : title[1];
      else if (line.startsWith("**")) scope = "";
      const item = line.match(/^-\s+(.+?)\s*$/);
      if (!item) return [];
      const content = item[1];
      return [scope && !/^【(?:PC|H5|双端共用)】/.test(content) ? `【${scope}】${content}` : content];
    });
    return { version, pcVersion, h5Version, highlights, field };
  });
}

export function parsePublishedVersionHistory(document: string): PublishedVersionRecord[] {
  return versionSections(document).flatMap(({ version, pcVersion, h5Version, highlights, field }) => {
    const date = field("发布日期");
    const time = field("发布时间")?.match(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d/)?.[0];
    const validDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
    if (field("发布状态") !== "已发布" || field("版本号") !== version || !validDate || !time) return [];
    return [{ version, pcVersion, h5Version, date: date!, time, highlights }];
  });
}

export function parseCurrentVersionCandidate(document: string, projectVersion: string): CurrentVersionCandidate | null {
  const version = `V${projectVersion.trim().replace(/^v/i, "")}`;
  if (!/^V\d+\.\d+\.\d+$/.test(version)) return null;
  const matching = versionSections(document).filter((section) => section.version === version);
  if (matching.length !== 1) return null;
  const { pcVersion, h5Version, highlights, field } = matching[0];
  if (field("版本号") !== version || field("发布状态") !== "待发布"
      || field("发布日期") !== "待发布" || field("发布时间") !== "待发布") return null;
  return { version, pcVersion, h5Version, highlights };
}

export function confirmPublishedCandidate(candidate: CurrentVersionCandidate, receipt: unknown): PublishedVersionRecord | null {
  if (!receipt || typeof receipt !== "object") return null;
  const { version, published_at: publishedAt } = receipt as Record<string, unknown>;
  if (`V${version}` !== candidate.version || typeof publishedAt !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(publishedAt)) return null;
  // Python 发布凭据可能携带六位微秒；按 JS 标准的三位毫秒解析，兼容 Safari。
  const normalized = publishedAt.replace(/\.(\d+)(?=Z|[+-]\d{2}:\d{2}$)/, (_, fraction: string) => `.${fraction.slice(0, 3).padEnd(3, "0")}`);
  const timestamp = Date.parse(normalized);
  if (!Number.isFinite(timestamp)) return null;
  const beijing = new Date(timestamp + 8 * 60 * 60 * 1000).toISOString();
  return { ...candidate, date: beijing.slice(0, 10), time: beijing.slice(11, 19) };
}
