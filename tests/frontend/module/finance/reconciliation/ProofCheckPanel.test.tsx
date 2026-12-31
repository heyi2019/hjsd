import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { ProofCheckPanel } from "@/finance/reconciliation/ProofCheckPanel";
import { proofChecksApi, type ProofCheck } from "@/shared/api/proofChecks.api";

vi.mock("@/shared/api/proofChecks.api");
vi.mock("@/business/orders/ledger/OrderEditDialog", () => ({
  OrderEditDialog: ({ orderId, onSaved }: { orderId: number; onSaved: () => void }) =>
    <button onClick={onSaved}>保存订单 {orderId}</button>,
}));
const row: ProofCheck = {
  flow_no: "SR00015", order_id: 7, account_id: 3, order_no: "HS0010", ledger_type: "BUSINESS", pool_id: 1, pool_name: "测试账户",
  amount: "4500.00", proof_amount: "4815.00", difference: "315.00", issues: ["mismatch"], proof_files: [],
  version: "v1", notified: false, reviewed_at: null, reviewed_by: null, reason: null, occurred_on: "2026-12-01",
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(proofChecksApi.list).mockResolvedValue({ items: [row], total: 1 });
});

it("凭证核对只在确认通知后发送，通知后仍能核实，核实无误后移出待处理", async () => {
  renderLight(<ProofCheckPanel clear={vi.fn()} />, { user: "admin" });
  fireEvent.click(await screen.findByText("通知核实"));
  expect(proofChecksApi.process).not.toHaveBeenCalled();
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [{ ...row, notified: true }], total: 1 });
  fireEvent.click(within(screen.getByRole("dialog")).getByText("确认通知"));
  expect(await screen.findByText("已通知录入人")).toBeInTheDocument();
  expect(proofChecksApi.process).toHaveBeenCalledWith(row, "notify", "");
  fireEvent.click(screen.getByText("核实无误"));
  const dialog = within(await screen.findByRole("dialog", { name: /核实无误/ }));
  fireEvent.change(dialog.getByLabelText("核实说明"), { target: { value: "已查原图" } });
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [], total: 0 });
  fireEvent.click(dialog.getByText("确认无误"));
  expect(await screen.findByText("暂无待核实的凭证异常")).toBeInTheDocument();
  expect(proofChecksApi.process).toHaveBeenLastCalledWith({ ...row, notified: true }, "confirm", "已查原图");
});

it("有误时直接打开同一订单编辑，保存后重新核对，不代替核实", async () => {
  renderLight(<ProofCheckPanel number={row.flow_no} clear={vi.fn()} />, { user: "admin" });
  fireEvent.click(await screen.findByText("有误，去更改"));
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [], total: 0 });
  fireEvent.click(await screen.findByText("保存订单 7"));
  await waitFor(() => expect(proofChecksApi.list).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("暂无待核实的凭证异常")).toBeInTheDocument();
  expect(proofChecksApi.process).not.toHaveBeenCalled();
});

it("无关联订单不显示更改，通知失败在当前确认框提示并保留异常", async () => {
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [{ ...row, order_id: null, order_no: null }], total: 1 });
  vi.mocked(proofChecksApi.process).mockRejectedValueOnce(new Error("录入人已停用"));
  renderLight(<ProofCheckPanel clear={vi.fn()} />, { user: "admin" });
  fireEvent.click(await screen.findByText("通知核实"));
  expect(screen.queryByText("有误，去更改")).not.toBeInTheDocument();
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByText("确认通知"));
  expect(await dialog.findByText(/录入人已停用/)).toBeInTheDocument();
  expect(proofChecksApi.list).toHaveBeenCalledTimes(1);
});

it("按完整流水号搜索并清除，已核实页显示核实记录并隐藏写操作", async () => {
  renderLight(<ProofCheckPanel clear={vi.fn()} />, { user: "admin" });
  expect(await screen.findByText("金额不符")).toBeVisible();
  expect(screen.getByText("¥315.00")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索流水号" }), { target: { value: " sr00015 " } });
  fireEvent.click(screen.getByLabelText("查询凭证流水"));
  await waitFor(() => expect(proofChecksApi.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ flow_no: row.flow_no, offset: 0 }), expect.anything()));
  fireEvent.click(screen.getByText("查看全部"));
  await waitFor(() => expect(proofChecksApi.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ flow_no: undefined }), expect.anything()));
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [{ ...row, reviewed_by: "小张", reason: "已查原图" }], total: 1 });
  fireEvent.click(screen.getByRole("tab", { name: "已核实" }));
  expect(await screen.findByText(/已查原图/)).toBeVisible();
  expect(screen.queryByText("有误，去更改")).not.toBeInTheDocument();
  expect(screen.queryByText("通知核实")).not.toBeInTheDocument();
});

it("单笔核对保留查看全部入口并省去列表查询和分页", async () => {
  const clear = vi.fn();
  renderLight(<ProofCheckPanel number={row.flow_no} clear={clear} />, { user: "admin" });
  expect(await screen.findByText("核实无误")).toBeVisible();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(document.querySelector(".ant-pagination")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
  expect(clear).toHaveBeenCalledOnce();
});

it("PC 凭证核对分列显示订单、流水、日期与账户，操作在同一行分组", async () => {
  renderLight(<ProofCheckPanel clear={vi.fn()} />, { user: "admin" });
  const action = await screen.findByText("核实无误");
  for (const title of ["订单号", "流水号", "日期", "资金账户", "凭证", "操作"]) {
    expect(screen.getByRole("columnheader", { name: title })).toBeVisible();
  }
  const group = action.closest(".ui-table-actions > .ant-space");
  expect(group).toHaveTextContent("通知核实");
  expect(group).toHaveTextContent("有误，去更改");
  expect(document.querySelector(".ant-pagination")).toBeNull();
});

it("单笔流水逐图展示转账和成交金额，保留差额且不自动核实", async () => {
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ items: [{ ...row,
    proof_files: [{ id: 1, file_name: "转账", amounts: ["1974.50"] },
      { id: 2, file_name: "成交", amounts: ["2840.50"] }],
  }], total: 1 });
  renderLight(<ProofCheckPanel number={row.flow_no} clear={vi.fn()} />, { user: "admin" });
  expect(await screen.findByText(/图1 1,?974\.50/)).toBeVisible();
  expect(screen.getByText(/图2 2,?840\.50/)).toBeVisible();
  expect(screen.getByText("凭证合计")).toBeVisible();
  expect(screen.getByText("¥315.00")).toBeVisible();
  expect(proofChecksApi.process).not.toHaveBeenCalled();
});
