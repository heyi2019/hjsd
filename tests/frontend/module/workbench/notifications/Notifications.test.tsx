import "./notificationFixtures";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { act, Profiler } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { prepareInboxEntry, readInboxPage } from "@/workbench/notifications/inboxEntry";
import { useInboxManagement } from "@/workbench/notifications/useInboxManagement";
import { Notifications } from "@/workbench/notifications/Notifications";
import { notificationsApi } from "@/shared/api/notifications.api";
import { clearOptionSetsCache, loadOptionSets } from "@/shared/lib/options/optionSets";
import { optionSetsApi } from "@/shared/api/options.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { useSession } from "@/shared/state/session";

function trackInboxFrames() {
  const frames: boolean[] = [];
  function capture() {
    const list = document.querySelector(".notifications__scroll");
    if (list) frames.push(!!list.querySelector(".ant-skeleton"));
  }
  return { frames, capture };
}

describe("工作台消息", () => {
  it("直达工作台只交接一次同端最新消息，不复用到翻页、重读或新会话", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "#/workbench");
    let current = true;
    try {
      prepareInboxEntry(true, () => current);
      await readInboxPage(true, "latest");
      expect(notificationsApi.list).toHaveBeenCalledTimes(1);
      expect(notificationsApi.list).toHaveBeenCalledWith({ limit: 3, category: "latest" });
      await readInboxPage(true, "latest");
      await readInboxPage(true, "latest", "next");
      expect(notificationsApi.list).toHaveBeenCalledTimes(3);
      prepareInboxEntry(false, () => current);
      await readInboxPage(true, "latest");
      current = false;
      await readInboxPage(false, "latest");
      expect(notificationsApi.list).toHaveBeenCalledTimes(6);
      expect(notificationsApi.list).toHaveBeenLastCalledWith({ limit: 10, category: "latest" });
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("按界面文案配置显示消息标题和空状态", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({ items: [{ code: "BUSINESS_OVERVIEW_REMINDERS", options: [
      { value: "inbox_title", label: "待办消息" }, { value: "inbox_empty", label: "暂无待办" },
    ] }] } as never);
    await loadOptionSets();
    const view = renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("暂无待办")).toBeVisible();
    expect(screen.getByText("待办消息")).toBeVisible();
    expect(gameTypesApi.list).not.toHaveBeenCalled();
    view.unmount();
    clearOptionSetsCache();
  });

  it("切换到未缓存的消息分类时首帧已有骨架，读取完成显示空态", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
    const { frames, capture } = trackInboxFrames();
    renderLight(<Profiler id="inbox" onRender={capture}><Notifications /></Profiler>, { user: "admin" });
    expect(await screen.findByText("暂无消息")).toBeVisible();
    frames.length = 0;
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    expect(frames[0]).toBe(true);
    expect(await screen.findByText("暂无消息")).toBeVisible();
  });

  it("手机切换消息分类保持滚动窗口，收起再展开恢复自适应", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
    const { frames, capture } = trackInboxFrames();
    const { container } = renderLight(<Profiler id="mobile-inbox" onRender={capture}><Notifications mobile /></Profiler>, { user: "admin" });
    const toggle = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    toggle("查看全部消息");
    const sale = await screen.findByRole("tab", { name: "售出" });
    await screen.findByText("暂无消息");
    const slot = container.querySelector(".inbox-batch-slot");
    expect(slot).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "批量" })).toBeNull();
    frames.length = 0;
    fireEvent.click(sale);
    expect(frames[0]).toBe(true);
    expect(container.querySelector(".inbox-batch-slot")).toBe(slot);
    await screen.findByText("暂无消息");
    const height = () => container.querySelector<HTMLElement>(".notifications__scroll")?.style.getPropertyValue("--message-list-height");
    expect(height()).toBe("var(--message-list-limit)");
    toggle("收起消息");
    toggle("查看全部消息");
    expect(height()).toBe("");
    await screen.findByText("暂无消息");
  });

it("切换分类后旧分类的迟到消息不会混入当前列表", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(notificationsApi.list)
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValue({ items: [{ id: 2, title: "售出", message: "当前分类消息", entity_type: "other", entity_id: "2", read_at: null }], next_cursor: null });

    renderLight(<Notifications />, { user: "admin" });
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "latest" })));
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    expect(await screen.findByRole("button", { name: /当前分类消息/ })).toBeInTheDocument();

    await act(async () => { finishOld({ items: [{ id: 1, title: "旧消息", message: "旧分类消息", entity_type: "other", entity_id: "1", read_at: null }], next_cursor: null }); await oldRequest; });
    expect(screen.getByRole("button", { name: /当前分类消息/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /旧分类消息/ })).not.toBeInTheDocument();
  });

it("切换用户后旧用户的迟到消息不会混入当前列表", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(notificationsApi.list)
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValue({ items: [{ id: 2, title: "提醒", message: "新用户消息", entity_type: "other", entity_id: "2", read_at: null }], next_cursor: null });
    function UserSwitcher() {
      const { switchUser } = useSession();
      return <button onClick={() => switchUser("operator")}>切换用户</button>;
    }

    renderLight(<><UserSwitcher /><Notifications /></>, { user: "admin" });
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "切换用户" }));
    expect(await screen.findByRole("button", { name: /新用户消息/ })).toBeInTheDocument();

    await act(async () => { finishOld({ items: [{ id: 1, title: "提醒", message: "旧用户消息", entity_type: "other", entity_id: "1", read_at: null }], next_cursor: null }); await oldRequest; });
    expect(screen.getByRole("button", { name: /新用户消息/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /旧用户消息/ })).not.toBeInTheDocument();
  });

it("离开工作台时关闭已打开的消息弹窗", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, title: "提醒详情", message: "消息内容", entity_type: "other", entity_id: "1", read_at: "2026-11-21" }], next_cursor: null });
    const view = renderLight(<Notifications active />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /消息内容/ }));
    expect(await screen.findByText("提醒详情")).toBeInTheDocument();
    view.rerender(<Notifications active={false} />);
    await waitFor(() => expect(screen.queryByText("提醒详情")).not.toBeInTheDocument());
  });

it("首次读取消息不触发滚动定位，切换分类仍返回顶部", async () => {
    const view = renderLight(<Notifications active={false} />, { user: "admin" });
    const list = view.container.querySelector(".notifications__scroll")!;
    const move = vi.fn();
    Object.defineProperty(list, "scrollTop", { configurable: true, get: () => 0, set: move });
    view.rerender(<Notifications active />);
    await screen.findByText("暂无消息");
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "库存消息" }));
    await waitFor(() => expect(move).toHaveBeenCalledWith(0));
  });

it("消息分类展示最新、售出和库存", async () => {
    const view = renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("暂无消息");
    for (const label of ["最新消息", "售出消息", "库存消息", "合约消息"]) expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "sale" })));
    fireEvent.click(screen.getByRole("tab", { name: "库存消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "inventory" })));
    fireEvent.click(screen.getByRole("tab", { name: "合约消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "contract" })));
    fireEvent.click(screen.getByRole("tab", { name: "资金消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "funds" })));
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
    view.unmount();
    vi.mocked(notificationsApi.syncReminders).mockClear().mockRejectedValueOnce(new Error("网络不可用"));
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("提醒同步失败。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText("提醒同步失败。")).not.toBeInTheDocument());
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(2);
  });

it("同一分类刷新保留原消息且不触发已读，返回后整体换成新消息", async () => {
  const interval = vi.spyOn(window, "setInterval");
  const item = { id: 1, title: "提醒", message: "刷新前消息", entity_type: "other", entity_id: "x", read_at: null };
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [item], next_cursor: null });
  try {
    renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("刷新前消息");
    let finish!: () => void;
    vi.mocked(notificationsApi.list).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ items: [{ ...item, id: 2, message: "刷新后消息" }], next_cursor: null });
    }));
    const timers = interval.mock.calls.filter(args => args[1] === 5 * 60_000);
    const tick = timers[timers.length - 1][0];
    await act(async () => { tick(); });
    const saved = screen.getByRole("button", { name: /刷新前消息/ });
    expect(saved).toBeDisabled();
    fireEvent.click(saved);
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText("正在更新消息")).toBeInTheDocument();
    await act(async () => finish());
    expect(await screen.findByText("刷新后消息")).toBeInTheDocument();
    expect(screen.queryByText("刷新前消息")).toBeNull();
  } finally {
    interval.mockRestore();
  }
});

it("停留工作台时定时刷新，滚动查看期间不打断", async () => {
    const interval = vi.spyOn(window, "setInterval");
    renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("暂无消息");
    const calls = () => interval.mock.calls.filter((args) => args[1] === 5 * 60_000);
    const run = async () => {
      const handlers = calls();
      const handler = handlers[handlers.length - 1]?.[0];
      expect(typeof handler).toBe("function");
      await act(async () => { (handler as () => void)(); });
    };
    const count = vi.mocked(notificationsApi.list).mock.calls.length;
    await run();
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledTimes(count + 1));
    const scroll = document.querySelector(".notifications__scroll") as HTMLDivElement;
    scroll.scrollTop = 100;
    await run();
    expect(notificationsApi.list).toHaveBeenCalledTimes(count + 1);
    interval.mockRestore();
  });
});

it("消息和待办共用版本检查，收起待办后主列表仍可刷新", async () => {
  const inbox = vi.fn(), todo = vi.fn();
  function Lists({ open, active = true, tab = "inbox" }: { open: boolean; active?: boolean; tab?: string }) {
    useInboxManagement(tab, active, false, inbox);
    useInboxManagement("todo", open, false, todo);
    return null;
  }
  vi.useFakeTimers();
  const revision = vi.mocked(notificationsApi.revision);
  let finish!: (value: string) => void;
  revision.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce("2").mockResolvedValueOnce("3");
  const view = renderLight(<Lists open />);
  try {
    await act(() => vi.advanceTimersByTimeAsync(6500));
    expect(revision).toHaveBeenCalledTimes(1);
    await act(async () => { finish("1"); });
    view.rerender(<Lists open tab="funds" />);
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(revision).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(revision).toHaveBeenCalledTimes(2);
    expect(inbox).toHaveBeenCalledTimes(1);
    expect(todo).toHaveBeenCalledTimes(1);
    view.rerender(<Lists open={false} />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(inbox).toHaveBeenCalledTimes(2);
    expect(todo).toHaveBeenCalledTimes(1);
    view.rerender(<Lists open={false} active={false} />);
    view.rerender(<Lists open />);
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(revision).toHaveBeenCalledTimes(3);
    view.unmount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(revision).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
