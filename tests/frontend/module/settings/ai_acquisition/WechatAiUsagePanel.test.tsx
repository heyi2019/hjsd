import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatAiUsagePanel } from "@/settings/ai_acquisition/WechatAiUsagePanel";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { aiUsage: vi.fn() } }));
vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [] } }));
vi.mock("@/shared/ui/PermissionButton", () => ({ PermissionButton: ({ children, onClick, "aria-label": label }: { children: React.ReactNode; onClick: () => void; "aria-label"?: string }) => <button aria-label={label} onClick={onClick}>{children}</button> }));

beforeEach(() => { vi.clearAllMocks(); });

it("显示已记录用量、估算费用和待核对的调用", async () => {
  vi.mocked(wechatApi.aiUsage).mockResolvedValue({ price_version: "deepseek-2026-12-11-peak", by_operation: [], totals: { calls: 2, input_tokens: 1000, output_tokens: 500, total_tokens: 1500, cached_tokens: 400, voice_duration_ms: 1000, estimated_yuan: "0.00543267", unknown_calls: 1, unpriced_calls: 0 }, recent: [{ id: 1, operation: "SEGMENT", project: "ACQUISITION", actor_name: "何一", attempt_count: 2, incomplete_calls: 1, model: "deepseek-flash", status: "MEASURED", conversation_id: 7, batch_id: 9, tokens: { input: 1000, output: 500, total: 1500, cached: 400, uncached: 600 }, duration_ms: null, estimated_yuan: "0.00521600", created_at: "2026-12-11T12:00:00" }] });
  render(<WechatAiUsagePanel />);
  expect(screen.getAllByRole("status", { name: "正在加载数据" })).toHaveLength(2);
  expect(await screen.findByText(/合计 1,500 Token/)).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "调用明细" })).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "操作人" })).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "操作时间" })).toBeInTheDocument();
  expect(screen.getByText(/已计量预估 ¥0\.01/)).toBeInTheDocument();
  expect(screen.getByText(/1 次调用待核对/)).toBeInTheDocument();
  expect(screen.getByText(/任务 9/)).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "AI获客分析" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "何一" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "2026-12-11 12:00:00" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "2 次" })).toBeInTheDocument();
  expect(screen.queryByText(/金额按元四舍五入保留两位/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "费用说明" }));
  expect(await screen.findByText(/金额按元四舍五入保留两位/)).toBeInTheDocument();
});

it("可以继续加载更早的调用明细并保留已显示记录", async () => {
  const totals = { calls: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_tokens: 1, voice_duration_ms: 0, estimated_yuan: "0.001", unknown_calls: 0, unpriced_calls: 0 };
  const record = { id: 2, operation: "SEGMENT", model: "deepseek-flash", status: "MEASURED", conversation_id: 7, batch_id: 9, tokens: { input: 10, output: 5, total: 15, cached: 1, uncached: 9 }, duration_ms: null, estimated_yuan: "0.001", created_at: "2026-12-11T12:00:00", attempts: [{ id: 2, operation: "SEGMENT", model: "deepseek-flash", status: "MEASURED", tokens: { input: 10, output: 5, total: 15, cached: 1, uncached: 9 }, estimated_yuan: "0.001", created_at: "2026-12-11T12:00:00" }, { id: 3, operation: "SYNTHESIS", model: "deepseek-flash", status: "UNKNOWN", tokens: null, estimated_yuan: null, created_at: "2026-12-11T12:01:00" }] };
  vi.mocked(wechatApi.aiUsage).mockResolvedValueOnce({ price_version: "test", by_operation: [], totals, recent: [record], next_before_id: 2 }).mockResolvedValueOnce({ price_version: "test", by_operation: [], totals, recent: [{ ...record, id: 1, batch_id: 8, project: "FINDER" }], next_before_id: null });
  render(<WechatAiUsagePanel />);
  await userEvent.click(await screen.findByRole("button", { name: "查看模型调用明细" }));
  const pending = within(screen.getByText("综合分析").closest("tr")!);
  expect(pending.getByText("费用待核对")).toBeInTheDocument();
  expect(pending.getByText("用量待核对")).toBeInTheDocument();
  expect(within(screen.getByText("分段分析").closest("tr")!).getByText("¥0.00")).toBeInTheDocument();
  expect(within(screen.getByText("任务 9").closest("tr")!).getByText("¥0.00")).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: "加载更多" }));
  expect(await screen.findByText("任务 8")).toBeInTheDocument();
  expect(screen.getByText("任务 9")).toBeInTheDocument();
  expect(screen.getByText("AI 找号")).toBeInTheDocument();
  expect(wechatApi.aiUsage).toHaveBeenLastCalledWith(2);
  expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
});

it("手机按用途统计按费用、次数和用量排列摘要，并保留待核对状态", async () => {
  const media = window.matchMedia("");
  vi.mocked(window.matchMedia).mockImplementationOnce(() => ({ ...media, matches: true }));
  vi.mocked(wechatApi.aiUsage).mockResolvedValue({
    price_version: "test",
    by_operation: [{ operation: "SEGMENT", calls: 2, total_tokens: 15, voice_duration_ms: 0, estimated_yuan: "0.01", incomplete_calls: 1 }],
    totals: { calls: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_tokens: 0, voice_duration_ms: 0,
      estimated_yuan: "0.01", unknown_calls: 1, unpriced_calls: 0 },
    recent: [],
  });
  render(<WechatAiUsagePanel />);
  const usage = await screen.findByRole("table", { name: "按用途统计" });
  const fields = Array.from(usage.querySelectorAll(".h5-record__summary > div"));
  expect(fields.map(field => field.getAttribute("data-field-key"))).toEqual(["operation", "cost", "calls", "usage"]);
  expect(within(usage).getByText("· 1 次待核对")).toBeInTheDocument();
});
