import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionHistoryPanel } from "@/settings/version_history/VersionHistoryPanel";
import { getVersionUpdate } from "@/shared/api/versionHistory.api";
import projectVersion from "@/../../VERSION?raw";

vi.mock("virtual:version-history", async () => {
  const { default: rawVersion } = await import("@/../../VERSION?raw");
  return { default: {
    publishedVersions: [{ version: "V1.3.3", h5Version: "V1.0.2", date: "2026-12-09", time: "06:01:50", highlights: ["旧版更新"] }],
    currentCandidate: { version: `V${rawVersion.trim().replace(/^v/i, "")}`, h5Version: "V1.1.0", highlights: ["当前版本更新"] },
  } };
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const version = projectVersion.trim().replace(/^v/i, "");

describe("版本记录", () => {
  it("更新摘要只接受与服务器一致的版本，且禁止浏览器缓存", async () => {
    const signal = new AbortController().signal;
    const data = { version: "V1.4.3", h5Version: "V1.1.3", highlights: ["优化订单显示。"] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
    expect(await getVersionUpdate("1.4.3", signal)).toEqual(data);
    expect(fetch).toHaveBeenCalledWith("/version-update.json?version=1.4.3", { cache: "no-store", signal });
    expect(await getVersionUpdate("1.4.4", signal)).toBeNull();
  });

  it("收到已核验发布凭据后立即展示当前版本及实际时间", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ version, published_at: "2026-12-09T09:13:37+00:00" }),
    }));
    render(<VersionHistoryPanel />);
    expect(await screen.findByText("当前版本更新")).toBeInTheDocument();
    expect(screen.getByText("2026-12-09 17:13")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`/release-info/${version}.json`, expect.objectContaining({ cache: "no-store" }));
  });

  it("凭据缺失时不将待发布内容标为最近发布", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    render(<VersionHistoryPanel />);
    expect(await screen.findByText("当前版本的发布记录尚未确认")).toBeInTheDocument();
    expect(screen.queryByText("当前版本更新")).not.toBeInTheDocument();
    expect(screen.queryByText("最近发布")).not.toBeInTheDocument();
  });

  it("上线凭据稍后生成时自动更新页面", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version, published_at: "2026-12-09T09:13:37+00:00" }) }));
    render(<VersionHistoryPanel />);
    await act(async () => {});
    expect(screen.queryByText("当前版本更新")).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("当前版本更新")).toBeInTheDocument();
  });
});
