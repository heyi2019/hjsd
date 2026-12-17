import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { WechatBatchAnalysis } from "@/customers/wechat/analysis/WechatBatchAnalysis";
import { wechatApi } from "@/shared/api/wechat.api";
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { batchList: vi.fn(), batchCreate: vi.fn(), batchProcess: vi.fn(), batchGet: vi.fn() } }));
it("可以继续加载较早的分析任务并保留当前任务", async () => {
  vi.mocked(wechatApi.batchList).mockReset()
    .mockResolvedValueOnce({ items: [{ id: 120, status: "COMPLETE", items: [] }], next_before_id: 120 } as never)
    .mockResolvedValueOnce({ items: [{ id: 1, status: "RUNNING", items: [] }], next_before_id: null } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[]} enabled />, { user: "admin" });
  expect(await screen.findByText(/任务 120：已完成/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "加载更早任务" }));
  expect(await screen.findByText(/任务 1：处理中/)).toBeInTheDocument();
  expect(screen.getByText(/任务 120：已完成/)).toBeInTheDocument();
  expect(wechatApi.batchList).toHaveBeenLastCalledWith({ before_id: 120 });
  expect(screen.queryByRole("button", { name: "加载更早任务" })).not.toBeInTheDocument();
});
it("筛选选择未完成期间不能误提交原有会话", async () => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [] } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled selectionPending />, { user: "admin" });
  const button = screen.getByRole("button", { name: "批量分析所选会话" });
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(wechatApi.batchCreate).not.toHaveBeenCalled();
});
it("批量分析所选会话并显示实际处理进度", async () => {
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [] } as never);
  vi.mocked(wechatApi.batchCreate).mockResolvedValue({ id: 9, status: "RUNNING", items: [{ conversation_id: 3, status: "PENDING", processed: 0, total: 1, cursor: 0, max_message_id: 8 }] } as never);
  vi.mocked(wechatApi.batchProcess).mockResolvedValue({ id: 9, status: "COMPLETE", items: [{ conversation_id: 3, status: "COMPLETE", processed: 1, total: 1, cursor: 8, max_message_id: 8 }] } as never);
  const onComplete = vi.fn();
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled onComplete={onComplete} />, { user: "admin" });
  fireEvent.click(screen.getByRole("button", { name: "批量分析所选会话" }));
  await waitFor(() => expect(wechatApi.batchCreate).toHaveBeenCalledWith([3], expect.any(String)));
  await waitFor(() => expect(wechatApi.batchProcess).toHaveBeenCalledWith(9, false));
  expect(await screen.findByText(/已处理 1 \/ 1/)).toBeInTheDocument();
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it("关闭自动分析仍可手动发起及继续批量任务", async () => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [{ id: 11, status: "RUNNING", items: [] }] } as never);
  vi.mocked(wechatApi.batchCreate).mockResolvedValue({ id: 9, status: "COMPLETE", items: [] } as never);
  vi.mocked(wechatApi.batchProcess).mockResolvedValue({ id: 11, status: "COMPLETE", items: [] } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled={false} />, { user: "admin" });
  const start = screen.getByRole("button", { name: "批量分析所选会话" });
  expect(start).toBeEnabled();
  fireEvent.click(start);
  expect(await screen.findByText(/任务 9：已完成/)).toBeInTheDocument();
  const resume = await screen.findByRole("button", { name: "继续处理" });
  expect(resume).toBeEnabled();
  fireEvent.click(resume);
  expect(await screen.findByText(/任务 11：已完成/)).toBeInTheDocument();
});

it("批量任务完成或部分失败后通知上层刷新", async () => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [] } as never);
  vi.mocked(wechatApi.batchCreate).mockResolvedValue({ id: 9, status: "RUNNING", items: [] } as never);
  vi.mocked(wechatApi.batchProcess).mockRejectedValue(new Error("暂时失败"));
  vi.mocked(wechatApi.batchGet).mockResolvedValue({ id: 9, status: "PARTIAL", items: [] } as never);
  const onComplete = vi.fn();
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled={false} onComplete={onComplete} />, { user: "admin" });
  fireEvent.click(screen.getByRole("button", { name: "批量分析所选会话" }));
  expect(await screen.findByText(/任务 9：部分失败/)).toBeInTheDocument();
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
});


it("创建失败重试复用键，选择会话变化后生成新键", async () => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [] } as never);
  vi.mocked(wechatApi.batchCreate).mockRejectedValue(new Error("网络失败"));
  const view = renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled />, { user: "admin" });
  const start = screen.getByRole("button", { name: "批量分析所选会话" });
  fireEvent.click(start);
  expect(await screen.findByText(/网络失败/)).toBeInTheDocument();
  fireEvent.click(start);
  await waitFor(() => expect(wechatApi.batchCreate).toHaveBeenCalledTimes(2));
  const first = vi.mocked(wechatApi.batchCreate).mock.calls[0][1];
  expect(first).toBeTruthy();
  expect(vi.mocked(wechatApi.batchCreate).mock.calls[1][1]).toBe(first);
  view.rerender(<WechatBatchAnalysis conversationIds={[4]} enabled />);
  await waitFor(() => expect(start).not.toBeDisabled());
  fireEvent.click(start);
  await waitFor(() => expect(wechatApi.batchCreate).toHaveBeenCalledTimes(3));
  expect(vi.mocked(wechatApi.batchCreate).mock.calls[2][1]).not.toBe(first);
});


it("只有查看权限时可查看任务但不能发起或继续分析", async () => {
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [{ id: 11, status: "RUNNING", items: [] }] } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled />, { user: "viewer" });
  expect(await screen.findByText(/任务 11/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "批量分析所选会话" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "继续处理" })).not.toBeInTheDocument();
});

it("跳过无变化会话并提示内容变化的任务需重新发起", async () => {
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [
    { id: 10, status: "COMPLETE", items: [{ conversation_id: 3, status: "SKIPPED", processed: 0, total: 0, cursor: 0, max_message_id: 8 }] },
    { id: 11, status: "PARTIAL", items: [{ conversation_id: 4, status: "STALE", processed: 1, total: 2, cursor: 3, max_message_id: 8 }] },
  ] } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[3]} enabled />, { user: "admin" });
  expect(await screen.findByText(/无变化，未调用模型/)).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "处理进度" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: /部分未完成/ })).toBeInTheDocument();
  expect(screen.getByText(/内容已变化，请重新发起/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重试失败项" })).not.toBeInTheDocument();
});

it("一次恢复任务中的多个失败会话", async () => {
  vi.clearAllMocks();
  const item = (conversation_id: number, status: string) => ({ conversation_id, status, processed: status === "COMPLETE" ? 1 : 0, total: 1, cursor: 0, max_message_id: 1 });
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [{ id: 12, status: "PARTIAL", items: [item(1, "FAILED"), item(2, "FAILED")] }] } as never);
  vi.mocked(wechatApi.batchProcess).mockReset()
    .mockResolvedValueOnce({ id: 12, status: "PARTIAL", items: [item(1, "COMPLETE"), item(2, "FAILED")] } as never)
    .mockResolvedValueOnce({ id: 12, status: "COMPLETE", items: [item(1, "COMPLETE"), item(2, "COMPLETE")] } as never);
  renderLight(<WechatBatchAnalysis conversationIds={[]} enabled />, { user: "admin" });
  expect(await screen.findByRole("cell", { name: /任务 12：部分失败/ })).toHaveAttribute("rowspan", "2");
  fireEvent.click(await screen.findByRole("button", { name: "重试失败项" }));
  expect(await screen.findByText(/任务 12：已完成/)).toBeInTheDocument();
  expect(wechatApi.batchProcess).toHaveBeenCalledTimes(2);
  expect(wechatApi.batchProcess).toHaveBeenNthCalledWith(1, 12, true);
  expect(wechatApi.batchProcess).toHaveBeenNthCalledWith(2, 12, true);
});

it("任务无进展时停止恢复并显示错误", async () => {
  vi.clearAllMocks();
  const task = { id: 13, status: "PARTIAL", items: [{ conversation_id: 1, status: "FAILED", processed: 0, total: 1, cursor: 0, max_message_id: 1 }] };
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [task] } as never);
  vi.mocked(wechatApi.batchProcess).mockReset().mockResolvedValue(task as never);
  renderLight(<WechatBatchAnalysis conversationIds={[]} enabled />, { user: "admin" });
  fireEvent.click(await screen.findByRole("button", { name: "重试失败项" }));
  expect(await screen.findByText(/任务未取得进展/)).toBeInTheDocument();
  expect(wechatApi.batchProcess).toHaveBeenCalledTimes(1);
});

it("增量任务逐条更新，完成后只补读一次完整快照", async () => {
  vi.clearAllMocks();
  const first = { conversation_id: 1, status: "RUNNING", processed: 0, total: 2, cursor: 0, max_message_id: 2 };
  const task = { id: 88, status: "RUNNING", items: [first] };
  const done = { ...first, status: "COMPLETE", processed: 2, cursor: 2 };
  vi.mocked(wechatApi.batchList).mockResolvedValue({ items: [task] });
  vi.mocked(wechatApi.batchProcess).mockReset()
    .mockResolvedValueOnce({ id: 88, status: "RUNNING", item: { ...first, processed: 1, cursor: 1 } })
    .mockResolvedValueOnce({ id: 88, status: "COMPLETE", item: done });
  vi.mocked(wechatApi.batchGet).mockResolvedValue({ ...task, status: "COMPLETE", items: [done] });
  renderLight(<WechatBatchAnalysis conversationIds={[]} enabled />, { user: "admin" });
  fireEvent.click(await screen.findByRole("button", { name: "继续处理" }));
  expect(await screen.findByText(/任务 88：已完成/)).toBeInTheDocument();
  expect(wechatApi.batchProcess).toHaveBeenCalledTimes(2);
  expect(wechatApi.batchGet).toHaveBeenCalledTimes(1);
});
