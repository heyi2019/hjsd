import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { versionHistoryPlugin } from "@/../scripts/versionHistoryPlugin";
import { confirmPublishedCandidate, parseCurrentVersionCandidate, parsePublishedVersionHistory, platformRelease } from "@/settings/version_history/versionHistory";

describe("已发布版本记录", () => {
  it("版本更新按端展示独立内容并在两端保留共用说明", () => {
    const record = parseCurrentVersionCandidate(`## 版本发布记录
### V1.7.18
**版本号：** V1.7.18
**H5 版本：** V1.5.14
**发布日期：** 待发布
**发布时间：** 待发布
**发布状态：** 待发布
#### 本次更新内容
**两端共用**
- 统一凭证
**PC**
- 优化 H5 预览
**H5 更新内容**
- 【H5】与 PC 同步
`, "1.7.18");
    expect(record?.highlights).toEqual(["【双端共用】统一凭证", "【PC】优化 H5 预览", "【H5】与 PC 同步"]);
    const release = { ...record!, date: "2026-12-29", time: "10:00:00" };
    expect(platformRelease(release, "pc")).toMatchObject({ label: "PC V1.7.18", highlights: ["统一凭证", "优化 H5 预览"] });
    expect(platformRelease(release, "h5")).toMatchObject({ label: "H5 V1.5.14", highlights: ["统一凭证", "与 PC 同步"] });
    const pcOnly = { ...release, pcVersion: "V1.6.8", highlights: ["【PC】订单", "【H5】本次无独立更新。"] };
    expect(platformRelease(pcOnly, "pc")).toMatchObject({ label: "PC V1.6.8", highlights: ["订单"] });
    expect(platformRelease(pcOnly, "h5").highlights).toEqual([]);
  });

  it("只提取已确认发布的版本和业务更新，保留 H5 独立版本", () => {
    const text = `# 版本管理

## 下一版待发布事项
- 不应显示。

## 版本发布记录

### V2.0.0
**版本号：** V2.0.0
**H5 版本：** V2.0.0
**发布日期：** 待发布
**发布时间：** 待发布
**发布状态：** 待发布
#### 本次更新内容
- 尚未上线。

### V1.3.3
**版本号：** V1.3.3
**H5 版本：** V1.0.2
**发布日期：** 2026-12-09
**发布时间：** 06:01:50（北京时间）
**发布状态：** 已发布
#### 本次更新内容
- 修复工作室运营页面。
- 优化手机端资金总览。
#### 本轮提交摘要
- 内部提交摘要不应展示。

### V1.2.5
**版本号：** V1.2.5
**发布日期：** 2026-12-06
**发布时间：** 20:26:31（北京时间）
**发布状态：** 已发布
#### 本次更新内容
- 完善工资发放管理。
`;
    expect(parsePublishedVersionHistory(text)).toEqual([
      { version: "V1.3.3", h5Version: "V1.0.2", date: "2026-12-09", time: "06:01:50", highlights: ["修复工作室运营页面。", "优化手机端资金总览。"] },
      { version: "V1.2.5", h5Version: null, date: "2026-12-06", time: "20:26:31", highlights: ["完善工资发放管理。"] },
    ]);
  });

  it("不展示发布状态、版本号或时间不完整的记录", () => {
    const text = `## 版本发布记录
### V1.0.0
**版本号：** V1.0.1
**发布日期：** 2026-12-09
**发布时间：** 06:01:50（北京时间）
**发布状态：** 已发布
#### 本次更新内容
- 不匹配。
### V0.9.0
**版本号：** V0.9.0
**发布日期：** 待发布
**发布时间：** 待发布
**发布状态：** 已发布
#### 本次更新内容
- 无有效时间。
`;
    expect(parsePublishedVersionHistory(text)).toEqual([]);
  });
});

describe("当前版本的发布记录", () => {
  const document = `## 版本发布记录
### V1.4.1
**版本号：** V1.4.1
**H5 版本：** V1.1.0
**发布日期：** 待发布
**发布时间：** 待发布
**发布状态：** 待发布
#### 本次更新内容
- 当前版本的更新。
#### 本轮提交摘要
- 不显示内部摘要。
### V1.5.0
**版本号：** V1.5.0
**发布日期：** 待发布
**发布时间：** 待发布
**发布状态：** 待发布
#### 本次更新内容
- 后续版本的更新。
`;

  it("仅提取与当前构建版本一致的待发布记录", () => {
    expect(parseCurrentVersionCandidate(document, "1.4.1\n")).toEqual({
      version: "V1.4.1", h5Version: "V1.1.0", highlights: ["当前版本的更新。"],
    });
    expect(parseCurrentVersionCandidate(document, "1.4.2")).toBeNull();
    const duplicate = document + document.slice(document.indexOf("### V1.4.1"), document.indexOf("### V1.5.0"));
    expect(parseCurrentVersionCandidate(duplicate, "1.4.1")).toBeNull();
  });

  it("构建产物只包含当前候选的公开内容，不包含其他草稿或提交摘要", () => {
    const directory = mkdtempSync(join(tmpdir(), "heijin-version-history-"));
    try {
      const documentPath = join(directory, "history.md");
      const versionPath = join(directory, "VERSION");
      writeFileSync(documentPath, document);
      writeFileSync(versionPath, "1.4.1\n");
      const plugin = versionHistoryPlugin(documentPath, versionPath);
      const load = plugin.load as unknown as (this: { addWatchFile(path: string): void }, id: string) => string;
      const source = load.call({ addWatchFile() {} }, "\0virtual:version-history");
      const result = JSON.parse(source.slice("export default ".length, -1));
      expect(result.currentCandidate).toEqual({ version: "V1.4.1", h5Version: "V1.1.0", highlights: ["当前版本的更新。"] });
      expect(source).not.toContain("后续版本的更新");
      expect(source).not.toContain("不显示内部摘要");
      const emitted: Array<{ fileName: string; source: string }> = [];
      const generate = plugin.generateBundle as unknown as (this: { emitFile(asset: { fileName: string; source: string }): void }) => void;
      generate.call({ emitFile: (asset) => emitted.push(asset) });
      expect(emitted).toHaveLength(1);
      expect(emitted[0].fileName).toBe("version-update.json");
      expect(JSON.parse(emitted[0].source)).toEqual({ version: "V1.4.1", h5Version: "V1.1.0", highlights: ["当前版本的更新。"] });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("仅用同版本的有效发布凭据确认记录，并展示北京时间", () => {
    const candidate = parseCurrentVersionCandidate(document, "1.4.1")!;
    expect(confirmPublishedCandidate(candidate, { version: "1.4.1", published_at: "2026-12-09T09:13:37+00:00" })).toEqual({
      ...candidate, date: "2026-12-09", time: "17:13:37",
    });
    expect(confirmPublishedCandidate(candidate, { version: "1.4.1", published_at: "2026-12-09T16:13:37.123456+00:00" })).toEqual({
      ...candidate, date: "2026-12-10", time: "00:13:37",
    });
    expect(confirmPublishedCandidate(candidate, { version: "1.5.0", published_at: "2026-12-09T09:13:37+00:00" })).toBeNull();
    expect(confirmPublishedCandidate(candidate, { version: "1.4.1", published_at: "2026-12-09T09:13:37" })).toBeNull();
    expect(confirmPublishedCandidate(candidate, null)).toBeNull();
  });

  it("当前版本已有发布记录时也生成对应的公开更新摘要", () => {
    const directory = mkdtempSync(join(tmpdir(), "heijin-version-history-"));
    try {
      const documentPath = join(directory, "history.md");
      const versionPath = join(directory, "VERSION");
      writeFileSync(documentPath, document.replace("**发布日期：** 待发布", "**发布日期：** 2026-12-10")
        .replace("**发布时间：** 待发布", "**发布时间：** 18:00:00（北京时间）")
        .replace("**发布状态：** 待发布", "**发布状态：** 已发布"));
      writeFileSync(versionPath, "1.4.1\n");
      const plugin = versionHistoryPlugin(documentPath, versionPath);
      const emitted: Array<{ fileName: string; source: string }> = [];
      const generate = plugin.generateBundle as unknown as (this: { emitFile(asset: { fileName: string; source: string }): void }) => void;
      generate.call({ emitFile: (asset) => emitted.push(asset) });
      expect(JSON.parse(emitted[0].source)).toEqual({ version: "V1.4.1", h5Version: "V1.1.0", highlights: ["当前版本的更新。"] });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
