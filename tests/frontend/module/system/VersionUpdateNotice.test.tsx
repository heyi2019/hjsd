import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VersionUpdateNotice } from "@/app/VersionUpdateNotice";
import { getBackendVersion } from "@/shared/api/client";
import { getReleaseReceipt, getVersionUpdate } from "@/shared/api/versionHistory.api";

vi.mock("@/shared/api/client", () => ({ getBackendVersion: vi.fn() }));
vi.mock("@/shared/api/versionHistory.api", () => ({ getReleaseReceipt: vi.fn(), getVersionUpdate: vi.fn() }));

describe("系统版本更新提示", () => {
  const refresh = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.2");
    vi.mocked(getReleaseReceipt).mockResolvedValue(null);
    vi.mocked(getVersionUpdate).mockResolvedValue(null);
  });

  it("版本相同时不显示提示或读取发布凭据", async () => {
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalled());
    expect(screen.queryByRole("status", { name: "系统更新" })).not.toBeInTheDocument();
    expect(getReleaseReceipt).not.toHaveBeenCalled();
  });

  it("仅在新版本发布确认后提示，且由用户选择刷新", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValueOnce(null).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    vi.mocked(getVersionUpdate).mockResolvedValue({ version: "V1.4.3", h5Version: "V1.1.3", highlights: ["修复手机登记。", "优化订单显示。"] });
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status", { name: "系统更新" })).not.toBeInTheDocument();
    fireEvent(window, new Event("focus"));
    const notice = await screen.findByRole("status", { name: "系统更新" });
    expect(notice).toHaveTextContent("先保存当前内容");
    fireEvent.click(await within(notice).findByText("查看更新内容"));
    expect(notice).toHaveTextContent("修复手机登记。");
    expect(within(notice).getByText("优化订单显示。")).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存后刷新" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("稍后提醒不反复打扰，同一会话发现更新的版本时再次提示", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    await screen.findByRole("status", { name: "系统更新" });
    fireEvent.click(screen.getByRole("button", { name: "稍后" }));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("status", { name: "系统更新" })).not.toBeInTheDocument();
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.4");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.4", published_at: "2026-12-10T18:05:00+08:00" });
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("status", { name: "系统更新" })).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("断网和无效发布凭据不误报，重新回到前台可重试", async () => {
    vi.mocked(getBackendVersion).mockRejectedValueOnce(new Error("offline")).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValueOnce({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" })
      .mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(1));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status", { name: "系统更新" })).not.toBeInTheDocument();
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByRole("status", { name: "系统更新" })).toBeInTheDocument();
  });

  it("更新说明暂时不可用时仍可提醒用户保存并刷新", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    vi.mocked(getVersionUpdate).mockRejectedValue(new Error("offline"));
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    expect(await screen.findByRole("status", { name: "系统更新" })).toHaveTextContent("先保存当前内容");
    expect(screen.queryByText("查看更新内容")).not.toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("兼容 Safari 对带微秒的发布时间解析", async () => {
    const originalParse = Date.parse;
    const parse = vi.spyOn(Date, "parse").mockImplementation((value) => /\.\d{4,}(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? NaN : originalParse(value));
    try {
      vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
      vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00.123456+08:00" });
      render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
      expect(await screen.findByRole("status", { name: "系统更新" })).toBeInTheDocument();
    } finally {
      parse.mockRestore();
    }
  });

  it("较早的慢请求不能覆盖较新的版本检查结果", async () => {
    let finishOld!: (value: string) => void;
    vi.mocked(getBackendVersion).mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValue("1.4.2");
    render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(2));
    await act(async () => { finishOld("1.4.3"); await Promise.resolve(); });
    expect(getReleaseReceipt).not.toHaveBeenCalled();
    expect(screen.queryByRole("status", { name: "系统更新" })).not.toBeInTheDocument();
  });

  it("使用中定时检查新版本，隐藏页面回到前台时立即检查", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      render(<VersionUpdateNotice currentVersion="1.4.2" onRefresh={refresh} />);
      await act(async () => { await Promise.resolve(); });
      vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
      vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByRole("status", { name: "系统更新" })).toBeInTheDocument();
      const count = vi.mocked(getBackendVersion).mock.calls.length;
      visibility.mockReturnValue("hidden");
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(getBackendVersion).toHaveBeenCalledTimes(count);
      visibility.mockReturnValue("visible");
      await act(async () => { fireEvent(document, new Event("visibilitychange")); });
      expect(getBackendVersion).toHaveBeenCalledTimes(count + 1);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });
});
