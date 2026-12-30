vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { proofs: async (type: string, number: string) =>
    type === "cashflow" && number === "ZC01" ? [{ id: 81, file_name: "凭证.mp4" }] : [] },
}));

import { orderCashflowDetails } from "@fixtures/shared/api/api-responses";
import { act, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InitialOrderCashflows } from "@/finance/cashflow/CashflowDetails";
import { OrderDetailFinanceSection } from "@/business/shared/order_detail/OrderDetailFinanceSection";
import { poolsApi } from "@/shared/api/pools.api";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { renderLight } from "@fixtures/shared/render";

beforeEach(() => {
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue(orderCashflowDetails());
});

afterEach(async () => {
  await act(async () => { await Promise.resolve(); });
  vi.restoreAllMocks();
});

it.each([
  ["admin", "OTHER"],
  ["viewer", "MANUAL"],
] as const)("无可用操作时隐藏资金明细操作列（%s / %s）", async (user, kind) => {
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([
    { id: 1, flow_no: "ZC01", kind, rebate_id: null, note: "测试流水", direction: "OUT", amount: "20.00", created_at: "2026-11-28T09:30:00", operator_user_ids: [], operator: "何一" },
  ], { count_out: 1, total_out: "20.00" }));
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user });
  await screen.findByText("测试流水");
  if (user === "admin") expect(await screen.findByRole("button", { name: "播放凭证1" })).toBeEnabled();
  expect(screen.queryByRole("columnheader", { name: "操作" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument();
});



it.each(["MANUAL", "REBATE"] as const)("编辑 %s 资金明细为零时提示并阻止保存", async (kind) => {
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([
    { id: 7, flow_no: "SR7", kind, rebate_id: kind === "REBATE" ? 1 : null, note: "测试流水", direction: "IN", amount: "67.50", created_at: "2026-10-15T10:20:00", operator_user_ids: [], operator: "admin" },
  ], { count_in: 1, total_in: "67.50" }));
  const update = vi.spyOn(orderCashflowsApi, "updateDetail").mockResolvedValue({} as never);
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const row = (await screen.findByText("测试流水")).closest("tr")!;
  await userEvent.click(within(row).getByRole("button", { name: "编辑" }));
  const input = within(row).getByLabelText("编辑金额");
  await userEvent.clear(input);
  await userEvent.click(within(row).getByRole("button", { name: "保存" }));
  expect(await within(row).findByText("请输入金额")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  await userEvent.type(input, "0.00");
  await userEvent.click(within(row).getByRole("button", { name: "保存" }));
  expect(await within(row).findByText("金额必须大于 0")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});

it("资金明细加载失败时合计显示不可用", async () => {
  vi.mocked(orderCashflowsApi.listDetails).mockRejectedValueOnce(new Error("明细加载失败"));
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const income = screen.getByText("总收入").parentElement!;
  expect(within(income).getByText("-", { exact: true })).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("明细加载失败");
  expect(screen.queryByText("资金明细加载失败")).toBeNull();
  expect(income).toHaveTextContent("不可用");
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("不可用");
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await within(income).findByText("0.00")).toBeVisible();
  expect(income).toHaveTextContent("0 笔");
});

it("资金明细保存被拒绝时保留已读汇总和当前草稿", async () => {
  vi.spyOn(poolsApi, "list").mockRejectedValueOnce(new Error("读取失败")).mockResolvedValue([
    { id: 1, code: "A", name: "原账户", status: "ACTIVE" },
    { id: 2, code: "B", name: "新账户", status: "ACTIVE" },
    { id: 3, code: "C", name: "停用账户", status: "DISABLED" },
  ]);
  const flow = { id: 1, pool_id: 1, pool_name: "原账户", flow_no: "ZC01", kind: "MANUAL" as const, rebate_id: null, note: "测试流水", direction: "OUT", amount: "20.00", created_at: "2026-11-28T09:30:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([flow], { count_out: 1, total_out: "20.00" }));
  vi.spyOn(orderCashflowsApi, "updateDetail").mockRejectedValueOnce(new Error("暂时无法保存"))
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: "ORDER_STATUS_CONFLICT", message: "资金明细已被修改" } } });
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const row = within((await screen.findByText(flow.note)).closest("tr")!);
  await userEvent.click(row.getByRole("button", { name: "编辑" }));
  const amount = row.getByLabelText("编辑金额");
  await userEvent.clear(amount);
  await userEvent.type(amount, "25.00");
  expect(row.getByRole("button", { name: "保存" })).toBeDisabled();
  await userEvent.click(await screen.findByRole("button", { name: "重试资金账户" }));
  expect(await row.findByRole("combobox", { name: "编辑资金账户 ZC01" })).toBeEnabled();
  expect(amount).toHaveValue("25.00");
  await userEvent.click(row.getByRole("combobox", { name: "编辑资金账户 ZC01" }));
  await userEvent.click(await screen.findByText("新账户"));
  expect(screen.queryByText("停用账户")).toBeNull();
  await userEvent.click(row.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法保存");
  expect(orderCashflowsApi.updateDetail).toHaveBeenCalledWith(1, 1, expect.objectContaining({
    pool_id: 2, expected: expect.objectContaining({ pool_id: 1 }),
  }));
  expect(row.getByText("新账户")).toBeVisible();
  expect(amount).toHaveValue("25.00");
  const expense = screen.getByText("总支出").parentElement;
  expect(expense).toHaveTextContent("20.00");
  expect(expense).toHaveTextContent("1 笔");
  expect(screen.queryByRole("button", { name: "重新加载" })).toBeNull();
  await userEvent.click(row.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("资金明细已被修改")).toBeVisible();
  expect(expense).toHaveTextContent("不可用");
  expect(amount).toHaveValue("25.00");
  await userEvent.click(row.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(expense).toHaveTextContent("20.00"));
});

it.each([
  ["缺失", null],
  ["编号不匹配", { id: 2, amount: "25.00", direction: "OUT" }],
  ["金额异常", { id: 1, amount: "无效金额", direction: "OUT" }],
  ["字段缺失", { id: 1, amount: "25.00", direction: "OUT" }],
] as const)("资金明细已保存但返回%s时提示重新加载", async (_label, invalid) => {
  const original = { id: 1, flow_no: "ZC01", kind: "MANUAL" as const, rebate_id: null, note: "测试流水", direction: "OUT", amount: "20.00", created_at: "2026-11-28T09:30:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValueOnce(orderCashflowDetails([original], { count_out: 1, total_out: "20.00" })).mockResolvedValueOnce(orderCashflowDetails([{ ...original, amount: "25.00" }], { count_out: 1, total_out: "25.00" }));
  const update = vi.spyOn(orderCashflowsApi, "updateDetail").mockResolvedValue(invalid as never);
  const changed = vi.fn();
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} onCashflowChanged={changed} />, { user: "admin" });
  const row = (await screen.findByText("测试流水")).closest("tr")!;
  await userEvent.click(within(row).getByRole("button", { name: "编辑" }));
  const amount = within(row).getByLabelText("编辑金额");
  await userEvent.clear(amount);
  await userEvent.type(amount, "25.00");
  await userEvent.click(within(row).getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("资金明细已更新，但返回数据异常，请重新加载");
  expect(screen.queryByLabelText("编辑金额")).not.toBeInTheDocument();
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("不可用");
  await waitFor(() => expect(changed).toHaveBeenCalled());
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await within(screen.getByRole("table", { name: "资金明细表" })).findByText("25.00")).toBeVisible();
  expect(update).toHaveBeenCalledTimes(1);
});

it.each([
  ["金额", { amount: "无效金额" }],
  ["负金额", { amount: "-1.00" }],
  ["收支方向", { direction: "INVALID" }],
  ["流水类型", { kind: undefined }],
  ["创建时间", { created_at: "无效时间" }],
] as const)("资金明细%s异常时提示并可重试", async (_label, invalid) => {
  const valid = { id: 1, flow_no: "ZC01", kind: "MANUAL" as const, rebate_id: null, note: "测试流水", direction: "OUT", amount: "20.00", created_at: "2026-11-28T09:30:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValueOnce(orderCashflowDetails([{ ...valid, ...invalid }] as never, { count_out: 1, total_out: "20.00" })).mockResolvedValueOnce(orderCashflowDetails([valid], { count_out: 1, total_out: "20.00" }));
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  expect(await screen.findByRole("alert")).toHaveTextContent("资金明细数据不可用");
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("不可用");
  expect(screen.queryByText("测试流水")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByText("测试流水")).toBeVisible();
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("20.00");
});

it("编辑资金明细后重新读取服务端汇总，保留同时入账的其他收支", async () => {
  const flow = { id: 1, flow_no: "SR01", kind: "MANUAL" as const, rebate_id: null, note: "补款", direction: "IN",
    amount: "10.00", created_at: "2026-11-02T10:00:00", operator_user_ids: [], operator: "admin" };
  const saved = { ...flow, amount: "12.00" };
  vi.mocked(orderCashflowsApi.listDetails)
    .mockResolvedValueOnce(orderCashflowDetails([flow], { count_in: 1, total_in: "10.00" }))
    .mockResolvedValue(orderCashflowDetails([saved, { ...flow, id: 2, flow_no: "SR02", note: "新收款" }],
      { count_in: 2, total_in: "22.00" }));
  vi.spyOn(orderCashflowsApi, "updateDetail").mockResolvedValue(saved);
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const target = within((await screen.findByText("补款")).closest("tr")!);
  await userEvent.click(target.getByRole("button", { name: "编辑" }));
  await userEvent.clear(target.getByLabelText("编辑金额"));
  await userEvent.type(target.getByLabelText("编辑金额"), "12.00");
  await userEvent.click(target.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("新收款")).toBeVisible();
  expect(screen.getByText("总收入").parentElement).toHaveTextContent("22.00");
  expect(screen.getByText("2 笔")).toBeVisible();
});



it("没有手填备注时不把流水类别当作备注展示", async () => {
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([
    { id: 1, flow_no: "SR01", pool_id: 2, pool_name: "收款专户", kind: "REBATE", rebate_id: 1, category: "REBATE", note: "", direction: "IN", amount: "123.45", created_at: "2026-11-02T10:00:00", operator_user_ids: [], operator: "admin" },
  ], { count_in: 1, total_in: "123.45" }));
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const table = await screen.findByRole("table", { name: "资金明细表" });
  const row = (await within(table).findByText("123.45")).closest("tr")!;
  expect(within(row).getByText("收款专户")).toBeVisible();
  expect(within(row).queryByText("返点")).not.toBeInTheDocument();
  expect(within(row).getByText("—", { selector: ".ui-desktop-detail-empty" })).toHaveClass("ui-desktop-detail-empty");
  const outgoing = screen.getByText("总支出").parentElement!;
  const incoming = screen.getByText("总收入").parentElement!;
  expect(outgoing).toHaveTextContent("0.00");
  expect(outgoing).toHaveTextContent("0 笔");
  expect(incoming).toHaveTextContent("123.45");
  expect(incoming).toHaveTextContent("1 笔");
});

it("订单资金明细展示全部流水并禁止直接编辑业务流水", async () => {
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([
    { id: 1, flow_no: "ZC01", kind: "MANUAL", rebate_id: null, note: "作图费", direction: "OUT", amount: "20.00", created_at: "2026-11-28T09:30:00", operator_user_ids: [], operator: "何一" },
    { id: 2, flow_no: "SR01", kind: "REBATE", rebate_id: 1, note: "买号返点", direction: "IN", amount: "13.00", created_at: "2026-11-28T23:07:00", operator_user_ids: [], operator: "何一" },
    { id: 3, flow_no: "ZC02", kind: "OTHER", rebate_id: null, note: "提号成本", direction: "OUT", amount: "4900.00", created_at: "2026-11-28T09:00:00", operator_user_ids: [], operator: "何一" },
    { id: 4, flow_no: "SR02", kind: "OTHER", rebate_id: null, note: "售出收入", direction: "IN", amount: "5225.00", created_at: "2026-11-28T10:00:00", operator_user_ids: [], operator: "何一" },
  ], { count_in: 2, count_out: 2, total_in: "5238.00", total_out: "4920.00" }));
  renderLight(<OrderDetailFinanceSection orderId={1} onCashflowChanged={() => undefined} orderExtras={[]} />, { user: "admin" });
  const table = await screen.findByRole("table", { name: "资金明细表" });
  expect(await within(table).findByText("作图费")).toBeInTheDocument();
  expect(within(table).getByText("买号返点")).toBeInTheDocument();
  expect(within(table).getByText("提号成本")).toBeInTheDocument();
  expect(within(table).getByText("售出收入")).toBeInTheDocument();
  expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(1, "all");
  expect(screen.getByText("总收入").parentElement).toHaveTextContent("5,238.00");
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("4,920.00");
  expect(within(table).getAllByRole("button", { name: "编辑" })).toHaveLength(2);
  expect(within(table).queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
});

it("切换订单后旧资金保存不阻止新订单编辑", async () => {
  const first = { id: 5, flow_no: "SR05", kind: "REBATE" as const, rebate_id: 5, note: "甲返点", direction: "IN", amount: "12.00", created_at: "2026-11-28T23:07:00", operator_user_ids: [], operator: "何一" };
  const second = { ...first, id: 6, flow_no: "SR06", rebate_id: 6, note: "乙返点", amount: "20.00" };
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderCashflowDetails([orderId === 1 ? first : second], { count_in: 1, total_in: orderId === 1 ? first.amount : second.amount }));
  let finish!: (value: typeof first) => void;
  const pending = new Promise<typeof first>((resolve) => { finish = resolve; });
  const update = vi.spyOn(orderCashflowsApi, "updateDetail").mockImplementation((orderId) => orderId === 1 ? pending : Promise.resolve(second));
  const view = renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const rowA = (await screen.findByText("甲返点")).closest("tr")!;
  await userEvent.click(within(rowA).getByRole("button", { name: "编辑" }));
  await userEvent.click(within(rowA).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  view.rerender(<OrderDetailFinanceSection orderId={2} orderExtras={[]} />);
  const rowB = (await screen.findByText("乙返点")).closest("tr")!;
  const edit = within(rowB).getByRole("button", { name: "编辑" });
  expect(edit).toBeEnabled();
  view.rerender(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />);
  const againA = (await screen.findByText("甲返点")).closest("tr")!;
  expect(within(againA).getByRole("button", { name: "编辑" })).toBeDisabled();
  view.rerender(<OrderDetailFinanceSection orderId={2} orderExtras={[]} />);
  const againB = (await screen.findByText("乙返点")).closest("tr")!;
  await userEvent.click(within(againB).getByRole("button", { name: "编辑" }));
  await userEvent.click(within(againB).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith(2, 6, expect.anything()));
  await act(async () => { finish(first); await pending; });
  expect(screen.getByText("乙返点")).toBeInTheDocument();
});

it("重开同单等待旧编辑完成后刷新明细和汇总，切换时不泄露上一单", async () => {
  const original = { id: 3, flow_no: "SR03", kind: "MANUAL" as const, rebate_id: null, note: "甲收款", direction: "IN",
    amount: "15.00", created_at: "2026-11-02T10:00:00", operator_user_ids: [], operator: "admin" };
  const saved = { ...original, amount: "19.00" };
  let finish!: (value: typeof saved) => void;
  const pending = new Promise<typeof saved>(resolve => { finish = resolve; });
  const update = vi.spyOn(orderCashflowsApi, "updateDetail").mockReturnValue(pending);
  const old = orderCashflowDetails([original], { count_in: 1, total_in: "15.00" });
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(old);
  const first = <OrderDetailFinanceSection orderId={1} orderExtras={[]} />;
  const view = renderLight(first, { user: "admin" });
  const row = within((await screen.findByText("甲收款")).closest("tr")!);
  await userEvent.click(row.getByRole("button", { name: "编辑" }));
  await userEvent.clear(row.getByLabelText("编辑金额"));
  await userEvent.type(row.getByLabelText("编辑金额"), "19.00");
  await userEvent.click(row.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  try {
    vi.mocked(orderCashflowsApi.listDetails).mockImplementationOnce(() => new Promise(() => {}));
    view.rerender(<OrderDetailFinanceSection orderId={2} orderExtras={[]} />);
    expect(screen.queryByText("甲收款")).toBeNull();
    view.rerender(first);
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled());
    vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([saved], { count_in: 1, total_in: "19.00" }));
  } finally {
    await act(async () => { finish(saved); await pending; });
  }
  await waitFor(() => expect(screen.getByText("总收入").parentElement).toHaveTextContent("19.00"));
  expect(within(screen.getByRole("table", { name: "资金明细表" })).getByText("19.00")).toBeVisible();
});

it("资金表单校验期间切换订单后不提交旧订单", async () => {
  const row = { id: 5, flow_no: "SR05", kind: "REBATE" as const, rebate_id: 5, note: "买号返点", direction: "IN", amount: "12.00", created_at: "2026-11-28T23:07:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderId === 1 ? orderCashflowDetails([row], { count_in: 1, total_in: row.amount }) : orderCashflowDetails());
  const originalUseForm = Form.useForm;
  let finish!: (value: { amount: string; created_at: string; operator_user_ids: number[] }) => void;
  const validation = new Promise<{ amount: string; created_at: string; operator_user_ids: number[] }>((resolve) => { finish = resolve; });
  vi.spyOn(Form, "useForm").mockImplementation((...args) => {
    const result = originalUseForm(...args);
    result[0].validateFields = () => validation as never;
    return result;
  });
  const update = vi.spyOn(orderCashflowsApi, "updateDetail");
  const view = renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const target = (await screen.findByText("买号返点")).closest("tr")!;
  await userEvent.click(within(target).getByRole("button", { name: "编辑" }));
  await userEvent.click(within(target).getByRole("button", { name: "保存" }));
  view.rerender(<OrderDetailFinanceSection orderId={2} orderExtras={[]} />);
  await waitFor(() => expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(2, "all"));
  await act(async () => { finish({ amount: "15.00", created_at: row.created_at, operator_user_ids: [] }); await validation; });
  expect(update).not.toHaveBeenCalled();
});

it("资金表单校验期间取消编辑后不提交旧草稿", async () => {
  const row = { id: 5, flow_no: "SR05", kind: "REBATE" as const, rebate_id: 5, note: "买号返点", direction: "IN", amount: "12.00", created_at: "2026-11-28T23:07:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([row], { count_in: 1, total_in: row.amount }));
  const originalUseForm = Form.useForm;
  let finish!: (value: { amount: string; created_at: string; operator_user_ids: number[] }) => void;
  const validation = new Promise<{ amount: string; created_at: string; operator_user_ids: number[] }>((resolve) => { finish = resolve; });
  vi.spyOn(Form, "useForm").mockImplementation((...args) => {
    const result = originalUseForm(...args);
    result[0].validateFields = () => validation as never;
    return result;
  });
  const update = vi.spyOn(orderCashflowsApi, "updateDetail");
  renderLight(<OrderDetailFinanceSection orderId={1} orderExtras={[]} />, { user: "admin" });
  const target = (await screen.findByText("买号返点")).closest("tr")!;
  await userEvent.click(within(target).getByRole("button", { name: "编辑" }));
  await userEvent.click(within(target).getByRole("button", { name: "保存" }));
  await userEvent.click(within(target).getByRole("button", { name: "取消" }));
  await act(async () => { finish({ amount: "15.00", created_at: row.created_at, operator_user_ids: [] }); await validation; });
  expect(update).not.toHaveBeenCalled();
});

it("订单明细外部刷新时保留正在编辑的资金草稿，取消后同步最新记录", async () => {
  const initial = { id: 5, flow_no: "SR05", kind: "REBATE" as const, rebate_id: 5, note: "买号返点", direction: "IN", amount: "12.00", created_at: "2026-11-28T23:07:00", operator_user_ids: [], operator: "何一" };
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValueOnce(orderCashflowDetails([initial], { count_in: 1, total_in: initial.amount })).mockResolvedValue(orderCashflowDetails([{ ...initial, amount: "18.00" }], { count_in: 1, total_in: "18.00" }));
  const view = renderLight(<OrderDetailFinanceSection orderId={1} refreshKey={1} orderExtras={[]} />, { user: "admin" });
  const row = (await screen.findByText("买号返点")).closest("tr")!;
  await userEvent.click(within(row).getByRole("button", { name: "编辑" }));
  const input = within(row).getByLabelText("编辑金额");
  await userEvent.clear(input);
  await userEvent.type(input, "15.00");
  view.rerender(<OrderDetailFinanceSection orderId={1} refreshKey={2} orderExtras={[]} />);
  expect(within(row).getByLabelText("编辑金额")).toHaveValue("15.00");
  await userEvent.click(within(row).getByRole("button", { name: "取消" }));
  expect(await within(screen.getByRole("table", { name: "资金明细表" })).findByText("18.00")).toBeInTheDocument();
  expect(orderCashflowsApi.listDetails).toHaveBeenCalledTimes(2);
});

it("订单编辑接手本次资金明细，刷新时不重复使用首屏结果", async () => {
  const take = vi.fn().mockResolvedValue(orderCashflowDetails());
  const section = (revision: number) => <InitialOrderCashflows.Provider value={take}>
    <OrderDetailFinanceSection orderId={17} refreshKey={revision} orderExtras={[]} />
  </InitialOrderCashflows.Provider>;
  const view = renderLight(section(1), { user: "admin" });
  await waitFor(() => expect(take).toHaveBeenCalledWith(17));
  expect(orderCashflowsApi.listDetails).not.toHaveBeenCalled();
  view.rerender(section(2));
  await waitFor(() => expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(17, "all"));
  expect(take).toHaveBeenCalledTimes(1);
});

it("无资金查看权限时不请求订单资金明细", () => {
  vi.mocked(orderCashflowsApi.listDetails).mockClear();
  const take = vi.fn();
  renderLight(<InitialOrderCashflows.Provider value={take}>
    <OrderDetailFinanceSection orderId={1} orderExtras={[]} />
  </InitialOrderCashflows.Provider>, { user: "employee" });
  expect(take).not.toHaveBeenCalled();
  expect(screen.getByText("无权查看资金明细")).toBeInTheDocument();
  expect(orderCashflowsApi.listDetails).not.toHaveBeenCalled();
});
