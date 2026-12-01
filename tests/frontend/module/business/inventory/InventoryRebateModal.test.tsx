import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { accounts, setupInventoryWrite } from "@fixtures/inventoryWriteSetup";
import { InventoryRebateModal } from "@/business/shared/rebate/RebateModal";
import type { Account } from "@/shared/api/types/accounts";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { rebatesApi } from "@/shared/api/rebates.api";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { resolveMock } from "@fixtures/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import * as format from "@/shared/lib/format";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");

let ui: ReturnType<typeof userEvent.setup>;
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  ui = setupInventoryWrite();
  updateListColumnScope({ code: "REBATE_DETAIL", label: "返点明细", columns: [] });
});

describe("InventoryRebateModal", () => {
  it("切换账号后旧员工加载错误不显示在新返点表单", async () => {
    let rejectOld!: (reason: Error) => void;
    vi.mocked(employeesApi.list).mockReset()
      .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; }))
      .mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }] as never);
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(1));
    rerender(<InventoryRebateModal account={accounts[1]} onClose={() => undefined} onCreated={() => undefined} />);
    await act(async () => rejectOld(new Error("旧员工加载失败")));
    expect(screen.queryByText("旧员工加载失败")).not.toBeInTheDocument();
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it("切换订单后恢复返点登记的默认操作人", async () => {
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const operator = await screen.findByRole("combobox", { name: "操作人" });
    await waitFor(() => expect(operator.closest(".ant-select")).toHaveTextContent("管理员"));
    rerender(<InventoryRebateModal account={accounts[1]} onClose={() => undefined} onCreated={() => undefined} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });
  it("返点登记跨日重试沿用草稿日期和幂等键", async () => {
    vi.spyOn(format, "today").mockReturnValueOnce("2026-11-30").mockReturnValue("2026-12-01");
    vi.mocked(rebatesApi.create).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({} as never);
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await ui.type(await screen.findByLabelText("返点金额"), "80");
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    expect(await screen.findByText(/网络超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(rebatesApi.create).mock.calls;
    expect(retry[0].collected_on).toBe(first[0].collected_on);
    expect(retry[1]).toBe(first[1]);
  });
  it("同一账号刷新对象时保留返点登记草稿", async () => {
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const amount = await screen.findByLabelText("返点金额");
    fireEvent.change(amount, { target: { value: "88" } });
    rerender(<InventoryRebateModal account={{ ...accounts[0] }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(await screen.findByLabelText("返点金额")).toHaveValue("88");
  });
  it("切换到没有来源订单的账号时清除上一账号返点明细", async () => {
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("1,000.00"));
    rerender(<InventoryRebateModal account={{ ...accounts[1], source_order_id: null }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(await screen.findByText("当前账号没有绑定来源订单，无法登记返点")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "返点明细表" })).not.toHaveTextContent("1,000.00");
  });
  it("加载途中切换到没有来源订单的账号时结束加载", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    vi.mocked(ordersApi.executionDetail).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalled());
    rerender(<InventoryRebateModal account={{ ...accounts[1], source_order_id: null }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(await screen.findByText("当前账号没有绑定来源订单，无法登记返点")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "返点明细表" })).toBeInTheDocument();
    await act(async () => finish({ account: accounts[0], orders: [] } as never));
    expect(screen.getByText("当前账号没有绑定来源订单，无法登记返点")).toBeInTheDocument();
  });
  it.each(["切换账号", "取消编辑"])("返点表单校验期间%s不会提交旧草稿", async (action) => {
    vi.mocked(rebatesApi.update).mockResolvedValue({ id: 41, rebate_no: "HS0001-RB01", amount: "12.00" } as never);
    const originalUseForm = Form.useForm;
    let finish!: (value: { amount: string }) => void;
    const validation = new Promise<{ amount: string }>((resolve) => { finish = resolve; });
    const formSpy = vi.spyOn(Form, "useForm").mockImplementation((...args) => {
      const result = originalUseForm(...args);
      result[0].validateFields = () => validation as never;
      return result;
    });
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(await within(table).findByRole("button", { name: "编辑" }));
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    if (action === "切换账号") rerender(<InventoryRebateModal account={accounts[1]} onClose={() => undefined} onCreated={() => undefined} />);
    else await ui.click(within(table).getByRole("button", { name: "取消" }));
    await act(async () => { finish({ amount: "12.00" }); await validation; });
    expect(rebatesApi.update).not.toHaveBeenCalled();
    formSpy.mockRestore();
  });
  it("返点明细随列表设置隐藏并调整列顺序", async () => {
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(within(table).getByText("1,000.00")).toBeInTheDocument());
    act(() => updateListColumnScope({
      code: "REBATE_DETAIL", label: "返点明细", columns: [
        { key: "operator", label: "操作人", locked: false, is_visible: true, sort_order: 0 },
        { key: "rebate_type", label: "类型", locked: false, is_visible: true, sort_order: 10 },
        { key: "collected_on", label: "返点时间", locked: false, is_visible: true, sort_order: 20 },
        { key: "amount", label: "金额", locked: false, is_visible: false, sort_order: 30 },
        { key: "actions", label: "操作", locked: false, is_visible: true, sort_order: 40 },
      ],
    }));
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["操作人", "类型", "返点时间", "操作"]);
    expect(within(table).queryByText("1,000.00")).not.toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "编辑" })).toBeInTheDocument();
  });

  it("切换返点订单后，旧订单迟到的返点明细不能覆盖当前数据", async () => {
    let finishFirst!: (value: Awaited<ReturnType<typeof rebatesApi.list>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof rebatesApi.list>>>((resolve) => { finishFirst = resolve; });
    const detail = (account: typeof accounts[number]) => ({
      account, orders: [{ active_consignments: [], order_id: account.source_order_id, order_type: "HS", events: [] }],
    }) as never;
    const rebate = (id: number, orderId: number, amount: string) => ({
      id, rebate_no: `RB${id}`, source_order_id: orderId, rebate_type: "BUY", channel: "买号返点", amount, status: "OPEN", collected_on: "2026-10-17", operator: "管理员",
    }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => detail(id === 21 ? accounts[0] : accounts[1]));
    vi.mocked(rebatesApi.list).mockImplementation((params) => params?.source_order_id === 21 ? first : Promise.resolve([rebate(2, 22, "222.00")]));
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0] as Account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await waitFor(() => expect(rebatesApi.list).toHaveBeenCalledWith(expect.objectContaining({ source_order_id: 21 })));
    rerender(<InventoryRebateModal account={accounts[1] as Account} onClose={() => undefined} onCreated={() => undefined} />);
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("222.00"));
    await act(async () => finishFirst([rebate(1, 21, "111.00")]));
    expect(table).toHaveTextContent("222.00");
    expect(table).not.toHaveTextContent("111.00");
  });

  it("返点明细按操作人顺序展示姓名，未知员工回退登记人", async () => {
    vi.mocked(rebatesApi.list).mockResolvedValue([
      { id: 51, rebate_no: "RB51", source_order_id: 21, rebate_type: "BUY", channel: "买号返点", amount: "10.00", status: "OPEN", collected_on: "2026-10-17", operator: "登记人", operator_user_ids: [2, 1, 999] },
      { id: 52, rebate_no: "RB52", source_order_id: 21, rebate_type: "BUY", channel: "买号返点", amount: "20.00", status: "OPEN", collected_on: "2026-10-17", operator: "登记人", operator_user_ids: [999] },
    ] as never);
    renderLight(<InventoryRebateModal account={accounts[0] as Account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("小红、管理员"));
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("小红、管理员");
    expect(rows[2]).toHaveTextContent("登记人");
  });

  it("上一单返点保存完成后，不关闭新订单的返点弹窗", async () => {
    seedOrderFormFields();
    let finish!: (value: Awaited<ReturnType<typeof rebatesApi.create>>) => void;
    vi.mocked(rebatesApi.create).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({} as never);
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: id === 21 ? accounts[0] : accounts[1], orders: [{ active_consignments: [], order_id: id, order_type: "HS", events: [] }],
    }) as never);
    vi.mocked(rebatesApi.list).mockResolvedValue([]);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />, { user: "admin" });
    const amount = await screen.findByLabelText("返点金额");
    fireEvent.change(amount, { target: { value: "100" } });
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledTimes(1));
    expect(amount).toBeDisabled();
    rerender(<InventoryRebateModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
    await waitFor(() => expect(screen.getByText("acc-2")).toBeInTheDocument());
    expect(screen.getByLabelText("返点金额")).toBeEnabled();
    expect(screen.getByRole("button", { name: "确认登记" })).not.toHaveClass("ant-btn-loading");
    rerender(<InventoryRebateModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />);
    await screen.findByText("acc-1");
    expect(screen.getByRole("button", { name: "确认登记" })).toHaveClass("ant-btn-loading");
    rerender(<InventoryRebateModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
    await screen.findByText("acc-2");
    const nextAmount = await screen.findByLabelText("返点金额");
    await waitFor(() => expect(screen.getByRole("button", { name: "确认登记" })).toBeEnabled());
    fireEvent.change(nextAmount, { target: { value: "200" } });
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledTimes(2));
    expect(rebatesApi.create).toHaveBeenLastCalledWith(expect.objectContaining({ source_order_id: 22 }), expect.any(String));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    onClose.mockClear();
    await act(async () => finish({} as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 1, source_order_id: 21 }));
  });

  it("在明细行内编辑并保持登记草稿，保存后刷新上层", async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    resolveMock(vi.mocked(rebatesApi.update), {
      id: 41, rebate_no: "HS0001-RB01", source_order_id: 21, rebate_type: "BUY",
      amount: "1200.00", status: "OPEN", collected_on: "2026-10-17", collected_at: "2026-10-17T14:30:00", operator: "何一", operator_user_ids: [1],
    });
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={onClose} onCreated={onCreated} />, { user: "admin" });
    const amount = await screen.findByLabelText("返点金额");
    fireEvent.change(amount, { target: { value: "88" } });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(within(table).getByRole("button", { name: "编辑" }));
    expect(screen.queryByText(/编辑返点 ·/)).not.toBeInTheDocument();
    expect(within(table).getByLabelText("编辑返点金额")).toBeInTheDocument();
    expect(within(table).getByLabelText("编辑返点时间")).toBeInTheDocument();
    const operator = within(table).getByRole("combobox", { name: "编辑操作人" });
    await ui.click(operator);
    await ui.click(await screen.findByText("小红"));
    fireEvent.change(within(table).getByLabelText("编辑返点金额"), { target: { value: "1200" } });
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(rebatesApi.update).toHaveBeenCalledTimes(1));
    expect(rebatesApi.update).toHaveBeenCalledWith(41, expect.objectContaining({ amount: "1200", operator_user_ids: [1, 2] }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(amount).toHaveValue("88");
  });

  it("编辑保存失败后可重试，提交中防止重复请求", async () => {
    let rejectUpdate!: (error: Error) => void;
    vi.mocked(rebatesApi.update).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectUpdate = reject; }));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(within(table).getByRole("button", { name: "编辑" }));
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(rebatesApi.update).toHaveBeenCalledTimes(1));
    expect(within(table).getByRole("button", { name: /保存/ })).toHaveClass("ant-btn-loading");
    expect(within(table).getByLabelText("编辑返点金额")).toBeDisabled();
    expect(within(table).getByLabelText("编辑返点时间")).toBeDisabled();
    await act(async () => rejectUpdate(new Error("保存失败，请重试")));
    expect(await screen.findByText(/保存失败，请重试/)).toBeInTheDocument();
    resolveMock(vi.mocked(rebatesApi.update), { id: 41, rebate_no: "HS0001-RB01", amount: "1200.00" });
    await ui.click(within(table).getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(rebatesApi.update).toHaveBeenCalledTimes(2));
  });

  it("删除误登记须确认，成功后移除该行并刷新上层", async () => {
    const onCreated = vi.fn();
    resolveMock(vi.mocked(rebatesApi.remove), undefined);
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={onCreated} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(within(table).getByRole("button", { name: "删除" }));
    expect(rebatesApi.remove).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(rebatesApi.remove).toHaveBeenCalledWith(41));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(within(table).queryByText("1,000.00")).not.toBeInTheDocument();
  });

  it("删除返点进行中禁止删除其他行，完成后可继续删除", async () => {
    vi.mocked(rebatesApi.list).mockResolvedValue([
      { id: 41, rebate_no: "RB41", source_order_id: 21, rebate_type: "BUY", amount: "10.00", collected_on: "2026-10-17", operator: "管理员" },
      { id: 42, rebate_no: "RB42", source_order_id: 21, rebate_type: "SELL", amount: "20.00", collected_on: "2026-10-17", operator: "管理员" },
    ] as never);
    let finish!: () => void;
    vi.mocked(rebatesApi.remove).mockReturnValueOnce(new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(within(table).getAllByRole("button", { name: "删除" })).toHaveLength(2));
    await ui.click(within(table).getAllByRole("button", { name: "删除" })[0]);
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(rebatesApi.remove).toHaveBeenCalledWith(41));
    expect(within(table).getAllByRole("button", { name: /删除/ })[1]).toBeDisabled();
    await act(async () => finish());
    await waitFor(() => expect(within(table).getByRole("button", { name: "删除" })).toBeEnabled());
    resolveMock(vi.mocked(rebatesApi.remove), undefined);
    await ui.click(within(table).getByRole("button", { name: "删除" }));
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(rebatesApi.remove).toHaveBeenCalledWith(42));
  });

  it("撤销失败时保留明细并显示错误", async () => {
    vi.mocked(rebatesApi.remove).mockRejectedValueOnce(new Error("撤销失败"));
    const onCreated = vi.fn();
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={onCreated} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(within(table).getByRole("button", { name: "删除" }));
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    expect(await screen.findByText(/撤销失败/)).toBeInTheDocument();
    expect(within(table).getByText("1,000.00")).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("历史返点没有操作人 ID 时，修改金额不会强制覆盖原登记人", async () => {
    vi.mocked(rebatesApi.list).mockResolvedValueOnce([{
      id: 41, rebate_no: "HS0001-RB01", rebate_type: "BUY", amount: "1000.00",
      collected_on: "2026-10-17", collected_at: "2026-10-17T14:30:00", operator: "历史登记人",
    }] as never);
    resolveMock(vi.mocked(rebatesApi.update), { id: 41, rebate_no: "HS0001-RB01", amount: "1001.00" });
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await ui.click(within(table).getByRole("button", { name: "编辑" }));
    fireEvent.change(within(table).getByLabelText("编辑返点金额"), { target: { value: "1001" } });
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(rebatesApi.update).toHaveBeenCalledWith(41, expect.objectContaining({ amount: "1001", operator_user_ids: undefined })));
  });

  it("操作人接口失败时显示错误，不伪造空操作人列表", async () => {
    vi.mocked(employeesApi.list).mockRejectedValueOnce({ isAxiosError: true, message: "Network Error" } as unknown as never);
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await waitFor(() => expect(document.querySelector(".ui-error-banner")).toBeTruthy());
  });

  it("提号分销已登记 BUY 后可登记买号返点", async () => {
    seedOrderFormFields();
    resolveMock(vi.mocked(ordersApi.executionDetail), {
      account: accounts[1],
      orders: [{ active_consignments: [],
        order_id: 22, order_no: "TH0002", order_type: "TH", trade_date: "2026-10-15", created_at: "2026-10-15T10:19:00", status: "ACTIVE",
        events: [{ id: 32, event_no: "EV0002", event_type: "BUY", amount: "200.00", occurred_on: "2026-10-15", occurred_at: "2026-10-15T10:20:00", portion: "PRINCIPAL", is_posted: true, operator: "admin" }],
      }],
    });
    renderLight(<InventoryRebateModal account={accounts[1]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    expect(await screen.findByLabelText(/^买号返点/)).toBeChecked();
    expect(screen.getByLabelText(/^卖号返点/)).toBeEnabled();
  });

  it("未售出代挂单可登记卖号返点，不能登记买号返点", async () => {
    seedOrderFormFields();
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { ...accounts[0], inventory_type: "CONSIGNMENT" },
      orders: [{ active_consignments: [], order_id: 21, order_no: "DG0001", order_type: "DG", status: "ACTIVE", events: [] }],
    } as never);
    renderLight(<InventoryRebateModal account={{ ...accounts[0], inventory_type: "CONSIGNMENT" }} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    expect(await screen.findByLabelText(/^卖号返点/)).toBeChecked();
    expect(screen.getByLabelText(/^卖号返点/)).toBeEnabled();
    expect(screen.getByLabelText(/^买号返点/)).toBeDisabled();
    await ui.type(screen.getByLabelText("返点金额"), "80");
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      source_order_id: 21, rebate_type: "SELL", amount: "80",
    }), expect.any(String)));
  });

  it("返点配置仅保留卖号选项时默认并提交卖号返点", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => allFormFields()
      .filter((field) => field.order_type_code === scope)
      .map((field) => scope === "INVREBATE" && field.field_key === "rebate_type"
        ? { ...field, options: [{ value: "SELL", label: "卖号返点" }] } : field));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    expect(await screen.findByLabelText("卖号返点")).toBeChecked();
    await ui.type(screen.getByLabelText("返点金额"), "80");
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      source_order_id: 21, rebate_type: "SELL", amount: "80",
    }), expect.any(String)));
  });
});
