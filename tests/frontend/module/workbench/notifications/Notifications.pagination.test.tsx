import "./notificationFixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { Notifications } from "@/workbench/notifications/Notifications";
import { notificationsApi } from "@/shared/api/notifications.api";

function item(id: number, prefix = "通知", entityId = id) {
  return {
    id, notification_type: "OTHER", title: "提醒", message: `${prefix} ${id}`,
    entity_type: "other", entity_id: String(entityId), created_at: "2026-11-21T09:30:00", read_at: null,
  };
}

function mockScrollableInbox() {
  const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  onTestFinished(() => {
    height.mockRestore();
    clientHeight.mockRestore();
  });
}

function scrollToBottom() {
  const scroll = document.querySelector<HTMLElement>(".notifications__scroll")!;
  scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
  fireEvent.scroll(scroll);
  return scroll;
}

describe("工作台消息分页", () => {
  it("消息分页有重叠时每条只显示一次，已读消息不会重新成为未读", async () => {
    mockScrollableInbox();
    const followUp = (id: number) => item(id, "跟进通知");
    vi.mocked(notificationsApi.list).mockImplementation(async ({ cursor }) => cursor
      ? { items: [3, 2, 1, 1].map(followUp), next_cursor: null }
      : { items: [3, 2].map(followUp), next_cursor: "page-2" });
    renderLight(<Notifications />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /跟进通知 3/ }));
    await waitFor(() => expect(notificationsApi.markReadBatch).toHaveBeenCalledTimes(1));
    const scroll = scrollToBottom();
    await waitFor(() => expect(scroll).toHaveTextContent("跟进通知 1"));
    expect(within(scroll as HTMLElement).getByRole("button", { name: /跟进通知 3/ })).toHaveTextContent("已读");
    expect(within(scroll as HTMLElement).getAllByText("跟进通知 2")).toHaveLength(1);
    expect(within(scroll as HTMLElement).getAllByText("跟进通知 1")).toHaveLength(1);
  });

  it("电脑从三条预览切换分类后回访最新消息保留只读正文", async () => {
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(11)], next_cursor: null })
      .mockResolvedValueOnce({ items: [item(22)], next_cursor: null })
      .mockImplementationOnce(() => new Promise(() => {}));
    const key = "workbench.pagination.preview";
    onTestFinished(() => localStorage.removeItem(key));
    renderLight(<Notifications preferenceKey={key} />, { user: "admin" });
    await screen.findByText("通知 11");
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    await screen.findByText("通知 22");
    fireEvent.click(screen.getByRole("tab", { name: /最新/ }));
    expect(screen.getByRole("button", { name: /通知 11/ })).toBeDisabled();
    expect(screen.queryByLabelText("正在加载消息")).toBeNull();
  });

  it("未读消息逐页滚动加载且不自动标已读", async () => {
    mockScrollableInbox();
    const items = Array.from({ length: 11 }, (_, i) => item(11 - i, "通知", i));
    vi.mocked(notificationsApi.list).mockImplementation(async (params) => ({ items: params.cursor ? items.slice(10) : items.slice(0, 10), next_cursor: params.cursor ? null : "page-2" }));
    renderLight(<WorkbenchPage />, { user: "admin" });
    await screen.findByRole("button", { name: /通知 11/ });
    expect(screen.queryByText("通知 8")).toBeNull();
    fireEvent.click(screen.getByText("查看全部消息"));
    await screen.findByText("通知 8");
    expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    scrollToBottom();
    expect(await screen.findByRole("button", { name: /^通知 1\s*未读\s*通知时间/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
    expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2", category: "latest" }));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });

  it("消息分页缺少游标时保留已加载消息并允许重试", async () => {
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "page-2" })
      .mockResolvedValueOnce({ items: [item(2)] } as never)
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 2/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).toBeNull();
  });

  it("异常页重试后仍能显示同页有效消息并继续翻页", async () => {
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "page-2" })
      .mockResolvedValueOnce({ items: [item(2), null], next_cursor: "page-3" } as never)
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: "page-3" })
      .mockResolvedValueOnce({ items: [item(3)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 2/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(await screen.findByRole("button", { name: /通知 3/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).toBeNull();
  });

  it("消息分页游标循环时停止追加并允许重试", async () => {
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "A" })
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: "B" })
      .mockResolvedValueOnce({ items: [item(3)], next_cursor: "A" })
      .mockResolvedValue({ items: [item(4)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 3/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 4/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).not.toBeInTheDocument();
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(5)], next_cursor: "A" })
      .mockResolvedValueOnce({ items: [item(6)], next_cursor: null });
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    expect(await screen.findByRole("button", { name: /通知 6/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).not.toBeInTheDocument();
  });
});
