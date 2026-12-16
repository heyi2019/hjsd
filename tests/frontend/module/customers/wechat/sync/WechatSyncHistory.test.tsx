import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { WechatSyncHistory } from "@/customers/wechat/sync/WechatSyncHistory";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { syncTaskList: vi.fn() } }));

it("按员工展示同步范围、消息数量和附件失败状态", async () => {
  vi.mocked(wechatApi.syncTaskList).mockResolvedValue({ limit: 11, offset: 0, items: [{ id: 12, owner_id: 7, account: "wx-test", device_id: "device-test", status: "PARTIAL", created_at: "2026-12-11T12:00:00", items: [
    { id: 20, source_id: "chat", name: "测试客户", kind: "PRIVATE", requested_since: "2026-12-01", requested_until: "2026-12-11T12:00:00Z", status: "PARTIAL", submitted_count: 2, first_message_at: 100, last_message_at: 200, error_code: "ATTACHMENT_INCOMPLETE" },
  ] }] } as never);
  renderLight(<WechatSyncHistory employees={[{ id: 7, display_name: "员工甲" }]} />, { user: "viewer" });
  fireEvent.click(screen.getByRole("button", { name: "查看同步历史" }));
  expect(await screen.findByText(/员工甲/)).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "同步状态" })).toBeInTheDocument();
  const row = screen.getByRole("row", { name: /测试客户/ });
  expect(screen.queryByText(/device-test/)).not.toBeInTheDocument();
  fireEvent.click(row.querySelector("button")!);
  expect(await screen.findByText(/device-test/)).toBeInTheDocument();
  expect(screen.getByText(/2026-12-01/)).toBeInTheDocument();
  expect(screen.getByText(/附件未完成/)).toBeInTheDocument();
  expect(screen.getByText(/已提交 2 条/)).toBeInTheDocument();
  expect(wechatApi.syncTaskList).toHaveBeenCalledWith({ limit: 11, offset: 0 });
});

it("加载失败时允许重新查询", async () => {
  vi.mocked(wechatApi.syncTaskList).mockReset().mockRejectedValueOnce(new Error("网络失败")).mockResolvedValue({ items: [], limit: 11, offset: 0 } as never);
  renderLight(<WechatSyncHistory employees={[]} />, { user: "viewer" });
  fireEvent.click(screen.getByRole("button", { name: "查看同步历史" }));
  expect(await screen.findByText("网络失败")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "刷新同步历史" }));
  expect(await screen.findByText("暂无同步任务。" )).toBeInTheDocument();
});

it("同步历史按任务预读一条，满十条末页不再显示可用的下一页", async () => {
  const tasks = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1, owner_id: 7, account: "wx", device_id: "device", status: "COMPLETE", created_at: "2026-12-11T12:00:00", items: [],
  }));
  vi.mocked(wechatApi.syncTaskList).mockReset().mockImplementation(async ({ offset, limit }) =>
    ({ offset, limit, items: tasks.slice(offset, offset + limit) }));
  renderLight(<WechatSyncHistory initiallyOpen employees={[]} />, { user: "viewer" });
  await screen.findByText("#10");
  expect(screen.queryByText("#11")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("#20");
  expect(screen.getByText("#11")).toBeVisible();
  expect(wechatApi.syncTaskList).toHaveBeenLastCalledWith({ limit: 11, offset: 10 });
  expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
});
