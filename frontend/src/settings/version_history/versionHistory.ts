export interface PublishedVersionRecord {
  version: string;
  h5Version: string | null;
  date: string;
  time: string;
  highlights: string[];
}

export function parsePublishedVersionHistory(document: string): PublishedVersionRecord[] {
  const text = document.replace(/\r\n/g, "\n");
  const history = text.split(/^## 版本发布记录[ \t]*$/m)[1]?.split(/^##\s+/m)[0];
  if (!history) return [];
  const headings = [...history.matchAll(/^### (V\d+\.\d+\.\d+)[ \t]*$/gm)];
  return headings.flatMap((heading, index) => {
    const section = history.slice(heading.index, headings[index + 1]?.index);
    const field = (name: string) => {
      const matches = [...section.matchAll(new RegExp(`^\\*\\*${name}：\\*\\*[ \\t]*([^\\n]+)$`, "gm"))];
      return matches.length === 1 ? matches[0][1].trim() : null;
    };
    const version = heading[1];
    const date = field("发布日期");
    const time = field("发布时间")?.match(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d/)?.[0];
    const validDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
    if (field("发布状态") !== "已发布" || field("版本号") !== version || !validDate || !time) return [];
    const rawH5Version = field("H5 版本");
    const h5Version = rawH5Version && /^V\d+\.\d+\.\d+$/.test(rawH5Version) ? rawH5Version : null;
    const details = section.split(/^#### 本次更新内容[ \t]*$/m)[1]?.split(/^#{2,4}\s+|^<!-- release-commits:start -->/m)[0] ?? "";
    const highlights = details.split("\n").flatMap((line) => {
      const item = line.match(/^-\s+(.+?)\s*$/);
      return item ? [item[1]] : [];
    });
    return [{ version, h5Version, date: date!, time, highlights }];
  });
}
