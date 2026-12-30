vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { proofs: async (type: string, number: string) =>
    type === "cashflow" && number === "SR-REBATE" ? [{ id: 81, file_name: "凭证.mp4" }] : [] },
}));

import { selectDifferentDay } from "@fixtures/shared/ui/selectDifferentDay";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { InventoryRebateModal } from "@/business/shared/rebate/RebateModal";
import type { Account } from "@/shared/api/types/accounts";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { poolsApi } from "@/shared/api/pools.api";
import { rebatesApi } from "@/shared/api/rebates.api";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
import { resolveMock } from "@fixtures/shared/api/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import * as session from "@/shared/state/session";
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
  it("返点打开时同步读取资金账户，订单仍在核验时禁止登记", async () => {
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(accounts[0].source_order_id, { action: "rebate" }));
    expect(poolsApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status", { name: "正在读取资料…" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "确认登记" })).toBeNull();
    expect(screen.queryByLabelText("返点金额")).toBeNull();
  });

  it("历史返点保留类型，累计涵盖所有可见记录，切换编辑保护当前草稿", async () => {
    const rows = ["BUY", "SELL", "UNSPECIFIED", "LEGACY"].map((kind, index) => ({
      id: index + 1, flow_no: index === 0 ? "SR-REBATE" : null, rebate_no: `RB0${index + 1}`, source_order_id: 21, rebate_type: kind,
      status: "OPEN", amount: ["1.01", "2.02", "3.03", "4.04"][index],
      collected_on: "2026-10-17", collected_at: "2026-10-17T11:00:00", created_at: "2026-10-17T11:00:00",
    }));
    vi.mocked(rebatesApi.list).mockResolvedValueOnce(rows);
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await within(table).findByText("LEGACY");
    expect(within(table).getByText("未注明类型")).toBeVisible();
    const summary = within(screen.getByRole("region", { name: "返点汇总" }));
    for (const [label, amount] of [["买号返点", "1.01"], ["卖号返点", "2.02"], ["累计返点", "10.10"]]) {
      expect(summary.getByText(label).parentElement).toHaveTextContent(amount);
    }
    const row = (number: string) => within(within(table).getByText(number).closest("tr")!);
    expect(await row("RB01").findByRole("button", { name: "播放返点凭证1" })).toBeEnabled();
    expect(row("RB02").queryByRole("button", { name: /播放/ })).toBeNull();
    await ui.click(row("RB01").getByRole("button", { name: "编辑" }));
    await ui.click(row("RB02").getByRole("button", { name: "编辑" }));
    expect(screen.queryByText("放弃未保存的修改？")).toBeNull();
    const amount = row("RB02").getByLabelText("编辑返点金额");
    fireEvent.change(amount, { target: { value: "77" } });
    await ui.click(row("RB03").getByRole("button", { name: "编辑" }));
    await ui.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(amount).toHaveValue("77");
    await ui.click(row("RB03").getByRole("button", { name: "编辑" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    expect(row("RB03").getByLabelText("编辑返点金额")).toHaveValue("3.03");
    expect(rebatesApi.update).not.toHaveBeenCalled();
  });

  it("只有登记权限时保留表单，隐藏历史、空提示和累计", async () => {
    const useSession = session.useSession;
    vi.spyOn(session, "useSession").mockImplementation(() => {
      const current = useSession();
      return { ...current, can: permission => permission !== "rebate.read" && current.can(permission) };
    });
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    await screen.findByLabelText("返点金额");
    expect(screen.getByRole("button", { name: "确认登记" })).toBeEnabled();
    expect(rebatesApi.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("table", { name: "返点明细表" })).toBeNull();
    expect(screen.queryByText("暂无返点明细")).toBeNull();
    expect(screen.queryByText("累计返点")).toBeNull();
  });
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

  it("返点登记跨日重试沿用草稿日期和幂等键", async () => {
    resolveMock(vi.mocked(poolsApi.list), [
      { id: 3, name: "预选账户", status: "ACTIVE", is_default: true },
      { id: 4, name: "改选账户", status: "ACTIVE" },
    ]);
    vi.spyOn(format, "today").mockReturnValueOnce("2026-11-30").mockReturnValue("2026-12-01");
    let finish!: (value: Awaited<ReturnType<typeof rebatesApi.create>>) => void;
    vi.mocked(rebatesApi.create).mockRejectedValueOnce(new Error("网络超时"))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const amount = await screen.findByLabelText("返点金额");
    fireEvent.change(amount, { target: { value: "0.00" } });
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    expect(await screen.findByText("返点金额必须大于 0")).toBeVisible();
    expect(rebatesApi.create).not.toHaveBeenCalled();
    await ui.clear(amount);
    await ui.type(amount, "80");
    const account = await screen.findByRole("combobox", { name: "资金账户" });
    await waitFor(() => expect(account.closest(".ant-select")).toHaveTextContent("预选账户"));
    await ui.click(account);
    await ui.click(await screen.findByText("改选账户", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    expect(await screen.findByText(/网络超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(rebatesApi.create).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/网络超时/)).not.toBeInTheDocument();
    const [first, retry] = vi.mocked(rebatesApi.create).mock.calls;
    expect(first[0].pool_id).toBe(4);
    expect(retry[0].collected_on).toBe(first[0].collected_on);
    expect(retry[1]).toBe(first[1]);
    await act(async () => { finish({} as never); });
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
    expect(within(table).getByRole("button", { name: "复制返点编号" })).toBeVisible();
    act(() => updateListColumnScope({
      code: "REBATE_DETAIL", label: "返点明细", columns: [
        { key: "proof_files", label: "支付凭证", locked: false, is_visible: false, sort_order: 60 },
        { key: "rebate_no", label: "返点编号", locked: false, is_visible: false, sort_order: 50 },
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
      account, orders: [{ active_consignments: [], order_id: account.source_order_id, order_type: "HS", status: "ACTIVE", events: [] }],
    }) as never;
    const rebate = (id: number, orderId: number, amount: string) => ({
      id, rebate_no: `RB${id}`, source_order_id: orderId, rebate_type: "BUY", channel: "买号返点", amount, status: "OPEN", collected_on: "2026-10-17", operator: "管理员",
    }) as never;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => {
      if (id === 21) await pending;
      return detail(id === 21 ? accounts[0] : accounts[1]);
    });
    vi.mocked(rebatesApi.list).mockImplementation((params) => params?.source_order_id === 21 ? first : Promise.resolve([rebate(2, 22, "222.00")]));
    const { rerender } = renderLight(<InventoryRebateModal account={accounts[0] as Account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    await waitFor(() => expect(rebatesApi.list).toHaveBeenCalledWith(expect.objectContaining({ source_order_id: 21 })));
    rerender(<InventoryRebateModal account={accounts[1] as Account} onClose={() => undefined} onCreated={() => undefined} />);
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("222.00"));
    await act(async () => { release(); finishFirst([rebate(1, 21, "111.00")]); });
    expect(table).toHaveTextContent("222.00");
    expect(table).not.toHaveTextContent("111.00");
  });

  it("员工目录缺少历史经办人时仍显示接口返回的完整姓名", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 2, username: "hong", display_name: "小红", is_active: true }]);
    vi.mocked(rebatesApi.list).mockResolvedValue([
      { id: 51, rebate_no: "RB51", source_order_id: 21, rebate_type: "BUY", channel: "买号返点", amount: "10.00", status: "OPEN", collected_on: "2026-10-17", operator: "小红、原经办人", operator_user_ids: [2, 42] },
    ] as never);
    renderLight(<InventoryRebateModal account={accounts[0] as Account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("小红、原经办人"));
  });

  it("上一单返点保存完成后，不关闭新订单的返点弹窗", async () => {
    seedOrderFormFields();
    let finish!: (value: Awaited<ReturnType<typeof rebatesApi.create>>) => void;
    vi.mocked(rebatesApi.create).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({} as never);
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: id === 21 ? accounts[0] : accounts[1], orders: [{ active_consignments: [], order_id: id, order_type: "HS", status: "ACTIVE", events: [] }],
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
    expect(within(table).queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
    await ui.click(within(table).getByRole("button", { name: "编辑" }));
    fireEvent.change(within(table).getByLabelText("编辑返点金额"), { target: { value: "0.00" } });
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    expect(await within(table).findByText("返点金额必须大于 0")).toBeVisible();
    expect(rebatesApi.update).not.toHaveBeenCalled();
    expect(screen.queryByText(/编辑返点 ·/)).not.toBeInTheDocument();
    expect(within(table).getByLabelText("编辑返点金额")).toBeInTheDocument();
    expect(within(table).getByLabelText("编辑返点时间")).toBeInTheDocument();
    const operator = within(table).getByRole("combobox", { name: "编辑操作人" });
    await ui.click(operator);
    await ui.click(await screen.findByText("小红"));
    fireEvent.change(within(table).getByLabelText("编辑返点金额"), { target: { value: "1200" } });
    const collectedAt = await selectDifferentDay("编辑返点时间");
    await ui.click(within(table).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(rebatesApi.update).toHaveBeenCalledTimes(1));
    expect(rebatesApi.update).toHaveBeenCalledWith(41, expect.objectContaining({ amount: "1200", collected_at: collectedAt + ":00", operator_user_ids: [1, 2] }));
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

  it("员工和返点明细分别失败时可独立重试，保留登记草稿", async () => {
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工加载失败"));
    vi.mocked(rebatesApi.list).mockRejectedValueOnce(new Error("返点加载失败"));
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    expect(await screen.findByText("员工加载失败")).toBeInTheDocument();
    expect(await screen.findByText("返点加载失败")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "返点明细表" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认登记" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重试加载" }));
    expect(await screen.findByLabelText("返点金额")).toBeEnabled();
    const table = await screen.findByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("1,000.00"));
    expect(screen.queryByText("返点加载失败")).not.toBeInTheDocument();
    expect(screen.getByText("员工加载失败")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("返点金额"), { target: { value: "88" } });
    const employeeAlert = screen.getByText("员工加载失败").closest('[role="alert"]')!;
    await ui.click(within(employeeAlert as HTMLElement).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText("员工加载失败")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    expect(screen.getByLabelText("返点金额")).toHaveValue("88");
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

  it("已取消订单不可新增返点，但已有返点仍可编辑", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: accounts[0],
      orders: [{ active_consignments: [], order_id: 21, order_no: "HS0001", order_type: "HS", status: "CANCELLED", events: [] }],
    } as never);
    renderLight(<InventoryRebateModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    expect(await screen.findByText("已取消订单不可新增返点，已有返点仍可编辑。")).toBeInTheDocument();
    expect(screen.getByLabelText(/^买号返点/)).toBeDisabled();
    expect(screen.getByLabelText(/^卖号返点/)).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认登记" })).toBeDisabled();
    const table = screen.getByRole("table", { name: "返点明细表" });
    await waitFor(() => expect(table).toHaveTextContent("1,000.00"));
    await ui.click(within(table).getByRole("button", { name: "编辑" }));
    expect(within(table).getByLabelText("编辑返点金额")).toBeEnabled();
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
