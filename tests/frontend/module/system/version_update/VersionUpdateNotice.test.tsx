import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VersionUpdateNotice } from "@/app/version_update/VersionUpdateNotice";
import { inboxHeadStart } from "@/workbench/notifications/inboxEntry";
import { getBackendVersion } from "@/shared/api/client";
import { getReleaseReceipt, getVersionUpdate, acknowledgeRelease, hasAcknowledgedRelease } from "@/shared/api/versionHistory.api";

vi.mock("@/workbench/notifications/inboxEntry", () => ({ inboxHeadStart: vi.fn() }));
vi.mock("@/shared/api/client", () => ({ getBackendVersion: vi.fn(), normalizeError: (error: Error) => error }));
vi.mock("@/shared/api/versionHistory.api", () => ({ getReleaseReceipt: vi.fn(), getVersionUpdate: vi.fn(), hasAcknowledgedRelease: vi.fn(), acknowledgeRelease: vi.fn() }));

vi.mock("virtual:version-history", () => ({ default: {
  currentCandidate: { version: "V1.4.2", h5Version: "V1.1.2", highlights: [
    "【PC】优化订单显示。", "【H5】手机端支持点按查看资金构成。", "【双端共用】改善凭证预览。",
  ] },
  publishedVersions: [
    { version: "V1.4.1", h5Version: "V1.1.1", date: "2026-12-09", highlights: ["【PC】桌面列表", "【H5】手机列表"] },
    { version: "V1.4.0", h5Version: "V1.1.0", date: "2026-12-08", highlights: ["优化订单显示。", "手机端支持点按查看资金构成。"] },
  ],
} }));

describe("系统版本更新提示", () => {
  const refresh = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.2");
    vi.mocked(getReleaseReceipt).mockResolvedValue(null);
    vi.mocked(getVersionUpdate).mockResolvedValue({
      version: "V1.4.3", pcVersion: "V1.4.3", h5Version: "V1.1.3", highlights: ["【双端共用】改善凭证预览。"],
    });
    vi.mocked(hasAcknowledgedRelease).mockResolvedValue(false);
    vi.mocked(acknowledgeRelease).mockResolvedValue(undefined);
  });

  it("首次版本检查等收件箱让行，卸载后取消排队探测", async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(inboxHeadStart).mockReturnValueOnce(wait).mockReturnValueOnce(wait);
    const notice = <VersionUpdateNotice platform="h5" currentVersion="1.4.2" onRefresh={refresh} />;
    render(notice).unmount();
    render(notice);
    expect(getBackendVersion).not.toHaveBeenCalled();
    await act(async () => { release(); await wait; });
    expect(getBackendVersion).toHaveBeenCalledTimes(1);
  });

  it("冷启动首次聚焦不重复探测，前台恢复的可见和聚焦事件只读取一次", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      const page = render(<VersionUpdateNotice platform="h5" currentVersion="1.4.2" onRefresh={refresh} />);
      await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(1));
      fireEvent(window, new Event("focus"));
      expect(getBackendVersion).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      fireEvent(window, new Event("focus"));
      expect(getBackendVersion).toHaveBeenCalledTimes(2);
      page.unmount();
      fireEvent(window, new Event("blur"));
      fireEvent(window, new Event("focus"));
      expect(getBackendVersion).toHaveBeenCalledTimes(2);
    } finally {
      visibility.mockRestore();
    }
  });

  it("仅在新版本发布确认后提示，且由用户选择刷新", async () => {
    vi.mocked(getBackendVersion).mockResolvedValueOnce("1.4.2").mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      .mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(hasAcknowledgedRelease).not.toHaveBeenCalled();
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    const notice = await screen.findByRole("dialog");
    expect(notice).toHaveTextContent("发现新版本");
    expect(screen.queryByText("稍后")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "立即刷新" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("仅手机更新时电脑不提示刷新，安装后也不弹窗或写入已读记录", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-12T18:00:00+08:00" });
    vi.mocked(getVersionUpdate).mockResolvedValue({
      version: "V1.4.3", pcVersion: "V1.4.2", h5Version: "V1.1.3", highlights: ["【H5】简化下拉刷新。"],
    });
    const page = render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getVersionUpdate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    page.rerender(<VersionUpdateNotice key="updated" platform="pc" currentVersion="1.4.3" onRefresh={refresh} />);
    await waitFor(() => expect(getVersionUpdate).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(acknowledgeRelease).not.toHaveBeenCalled();
  });

  it("仅电脑更新或两端均无更新时手机不弹窗，摘要暂缺时等待重试", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-12T18:00:00+08:00" });
    const notes = { version: "V1.4.3", pcVersion: "V1.4.3", h5Version: "V1.1.2" };
    vi.mocked(getVersionUpdate).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...notes, highlights: ["【PC】对账列表"] })
      .mockResolvedValueOnce({ ...notes, highlights: [] });
    const page = render(<VersionUpdateNotice platform="h5" currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getVersionUpdate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getVersionUpdate).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    page.rerender(<VersionUpdateNotice key="updated" platform="h5" currentVersion="1.4.3" onRefresh={refresh} />);
    await waitFor(() => expect(getVersionUpdate).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(acknowledgeRelease).not.toHaveBeenCalled();
  });

  // 旧版没有终端标签，保留原始说明，不能根据句子里出现的设备名称猜测归属。
  it("电脑端直接显示电脑和手机的全部更新说明", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.0");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.0", published_at: "2026-12-08T18:00:00+08:00" });
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.0" onRefresh={refresh} />);
    expect(await screen.findByText("优化订单显示。")).toBeVisible();
    expect(screen.getByText("手机端支持点按查看资金构成。")).toBeVisible();
  });

  it("电脑更新提示仅展示 PC 版本、本端和共用说明，历史记录也按端分开", async () => {
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    expect(await screen.findByText("优化订单显示。")).toBeVisible();
    expect(screen.getByText("PC V1.4.2")).toBeVisible();
    expect(screen.getByText("改善凭证预览。")).toBeVisible();
    expect(screen.queryByText(/手机端支持|H5 V1.1.2/)).toBeNull();
    expect(screen.queryByLabelText("切换更新说明")).toBeNull();
    fireEvent.click(screen.getByText("查看完整更新记录"));
    fireEvent.click(screen.getByText(/PC V1.4.1/));
    expect(await screen.findByText("桌面列表")).toBeVisible();
    expect(screen.queryByText(/手机列表/)).toBeNull();
  });

  it("每人确认本端更新，不能通过遮罩、退出键或查看历史跳过，失败可重试", async () => {
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" });
    vi.mocked(acknowledgeRelease).mockRejectedValueOnce(new Error("确认失败"));
    render(<VersionUpdateNotice platform="h5" currentVersion="1.4.2" onRefresh={refresh} />);
    await screen.findByText("手机端支持点按查看资金构成。");
    expect(screen.queryByText(/优化订单显示|V1\.4\.2/)).toBeNull();
    expect(screen.getByText("改善凭证预览。")).toBeVisible();
    expect(screen.getByText("H5 V1.1.2")).toBeVisible();
    expect(screen.queryByLabelText("切换更新说明")).toBeNull();
    expect(hasAcknowledgedRelease).toHaveBeenCalledWith("1.4.2", "h5", expect.any(AbortSignal));
    fireEvent.click(screen.getByText("查看完整更新记录"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", keyCode: 27 });
    fireEvent.click(document.querySelector(".ant-modal-wrap")!);
    expect(acknowledgeRelease).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("我知道了"));
    await screen.findByText("确认失败");
    fireEvent.click(screen.getByText("我知道了"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(acknowledgeRelease).toHaveBeenCalledWith("1.4.2", "h5");
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("已经确认的账号在同端重新进入时不重复弹窗", async () => {
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" });
    vi.mocked(hasAcknowledgedRelease).mockResolvedValue(true);
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(hasAcknowledgedRelease).toHaveBeenCalledWith("1.4.2", "pc", expect.any(AbortSignal)));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("断网和无效发布凭据不误报，重新回到前台可重试", async () => {
    vi.mocked(getBackendVersion).mockRejectedValueOnce(new Error("offline")).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValueOnce({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" })
      .mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(1));
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getReleaseReceipt).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent(window, new Event("blur"));
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("编辑器和抽屉内表单关闭后立即弹窗，搜索与隐藏表单不阻挡刷新", async () => {
    vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
    function Page({ editing }: { editing: boolean }) {
      return <><div className="ui-desktop-toolbar"><input type="search" /></div>
        <div hidden={!editing}><div className="business-registration-form"><input /></div></div>
        {editing && <div className="ant-drawer-body"><textarea /></div>}
        <VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} /></>;
    }
    const view = render(<Page editing />);
    expect(await screen.findByRole("status", { name: "系统更新" })).toHaveTextContent("保存或取消");
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<Page editing={false} />);
    await screen.findByText("立即刷新");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("常驻表单输入后保护草稿，重置时即使字段仍在也恢复更新提示", async () => {
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" });
    render(<>
      <form><input aria-label="备注" /><input type="search" /><button type="reset">重置</button></form>
      <VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />
    </>);
    fireEvent.input(screen.getByLabelText("备注"), { target: { value: "待提交" } });
    fireEvent.input(screen.getByRole("searchbox"), { target: { value: "查找" } });
    await screen.findByRole("status", { name: "系统更新" });
    fireEvent.click(screen.getByText("重置"));
    await screen.findByText("我知道了");
    expect(acknowledgeRelease).not.toHaveBeenCalled();
  });

  it("本人已确认后，较早发出的未读查询不能再次弹窗", async () => {
    vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.2", published_at: "2026-12-10T18:00:00+08:00" });
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    await screen.findByText("我知道了");
    let resolve!: (read: boolean) => void;
    vi.mocked(hasAcknowledgedRelease).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(hasAcknowledgedRelease).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText("我知道了"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => resolve(false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("兼容 Safari 对带微秒的发布时间解析", async () => {
    const originalParse = Date.parse;
    const parse = vi.spyOn(Date, "parse").mockImplementation((value) => /\.\d{4,}(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? NaN : originalParse(value));
    try {
      vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
      vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00.123456+08:00" });
      render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    } finally {
      parse.mockRestore();
    }
  });

  it("较早的慢请求不能覆盖较新的版本检查结果", async () => {
    let finishOld!: (value: string) => void;
    vi.mocked(getBackendVersion).mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValue("1.4.2");
    render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(getBackendVersion).toHaveBeenCalledTimes(2));
    await act(async () => { finishOld("1.4.3"); await Promise.resolve(); });
    expect(getReleaseReceipt).toHaveBeenCalledTimes(1);
    expect(getReleaseReceipt).toHaveBeenCalledWith("1.4.2", expect.any(AbortSignal));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("使用中定时检查新版本，隐藏页面回到前台时立即检查", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      render(<VersionUpdateNotice platform="pc" currentVersion="1.4.2" onRefresh={refresh} />);
      await act(async () => { await Promise.resolve(); });
      vi.mocked(getBackendVersion).mockResolvedValue("1.4.3");
      vi.mocked(getReleaseReceipt).mockResolvedValue({ version: "1.4.3", published_at: "2026-12-10T18:00:00+08:00" });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      const count = vi.mocked(getBackendVersion).mock.calls.length;
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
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
