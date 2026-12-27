import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import { useState, type Key } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { orderCashflowDetails, inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { useInventoryActions } from "@/business/inventory/InventoryPanel/useInventoryActions";
import { appMessage } from "@/shared/ui/appFeedback";
import type { Account } from "@/shared/api/types/accounts";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { stocksApi } from "@/shared/api/stocks.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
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

async function loadStandaloneActionExecution(account: Account, isActive: () => boolean) {
  if (account.source_order_id == null) return null;
  const detail = await ordersApi.executionDetail(account.source_order_id);
  return isActive() ? { detail, isCurrent: isActive } : null;
}

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = setupInventoryWrite();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([{ id: 1, flow_no: "CF0001", kind: "MANUAL", rebate_id: null, note: "手续费", direction: "OUT", amount: "100.00", created_at: "2026-10-15T10:20:00", operator_user_ids: [1], operator: "admin" }], { count_out: 1, total_out: "100.00" }));
});

describe("InventoryPanel：写入与长路径", () => {
  it("代挂在库账号不再提供独立取消入口", async () => {
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([{
      account: { ...accounts[0], inventory_type: "CONSIGNMENT" },
      order: {
        id: 21,
        order_no: "DG-2026-0001",
        order_type: "DG",
        trade_date: "2026-10-15",
        account_id: 1,
        account_status: "WAITING",
        status: "ACTIVE",
      },
    }], {
      type_counts: { CONSIGNMENT: 1 },
      game_types: ["王者荣耀"],
      stats: { account_count: 1, in_transit_cost: "0.00", over_7d_count: 0, over_30d_count: 0 },
    }) as never);

    renderLight(<InventoryPanel />, { user: "admin" });
    const row = await screen.findByText("acc-1");
    expect(within(row.closest("tr") as HTMLElement).queryByRole("button", { name: "取消" })).toBeNull();
  });

  it("库存退款金额拒绝超过两位小数", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [{ id: 101, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", is_posted: true }] }] } as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "取消" }));
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    await waitFor(() => expect(within(modal).getByRole("button", { name: "返回" })).toHaveFocus());
    fireEvent.change(within(modal).getByLabelText("退回金额"), { target: { value: "1.234" } });
    await ui.type(within(modal).getByLabelText("取消原因"), "测试退款");
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    expect(await within(modal).findByText("退回金额必须是数字，最多两位小数")).toBeInTheDocument();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
  });

  it("库存退款大额超过剩余一分时提示并阻止提交", async () => {
    const amount = "9999999999999999.98";
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [{ id: 101, event_type: "BUY", amount, cancellable_amount: amount, portion: "PRINCIPAL", is_posted: true }] }] } as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "取消" }));
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    const input = within(modal).getByLabelText("退回金额");
    await ui.clear(input);
    await ui.type(input, "9999999999999999.99");
    await ui.type(within(modal).getByLabelText("取消原因"), "测试退款");
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    expect(await within(modal).findByText("退回金额不能超过 ¥9,999,999,999,999,999.98")).toBeInTheDocument();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
  });

  it("连续取消不同库存订单时，旧详情不能覆盖订单和退款金额", async () => {
    let finishFirst!: (detail: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finishFirst = resolve; });
    const secondAccount = { ...accounts[1], status: "WAITING" };
    const detail = (account: typeof accounts[number], orderId: number, eventId: number, amount: string) => ({
      account, orders: [{ active_consignments: [], order_id: orderId, events: [{ id: eventId, event_type: "BUY", amount, cancellable_amount: amount, portion: "PRINCIPAL", is_posted: true }] }],
    }) as never;
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([
      { account: accounts[0], order: { id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", account_id: 1, account_status: "WAITING", status: "ACTIVE" } },
      { account: secondAccount, order: { id: 22, order_no: "TH0002", order_type: "TH", trade_date: "2026-10-15", account_id: 2, account_status: "WAITING", status: "ACTIVE" } },
    ]) as never);
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 21 ? first : Promise.resolve(detail(secondAccount, 22, 202, "250.00")));
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "取消" }));
    await ui.click(within(screen.getByText("acc-2").closest("tr")!).getByRole("button", { name: "取消" }));
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("250.00");
    fireEvent.change(within(modal).getByLabelText("取消原因"), { target: { value: "第二单" } });
    await act(async () => finishFirst(detail(accounts[0], 21, 101, "100.00")));
    expect(modal).toHaveAccessibleName("取消入库登记 · TH-2026-0002");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("250.00");
    expect(within(modal).getByLabelText("取消原因")).toHaveValue("第二单");
    await ui.click(within(modal).getByLabelText("收款账户"));
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(22, expect.objectContaining({ amount: "250.00", offset_event_id: 202, reason: "第二单" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("库存取消详情加载期间切换到售出，迟到的取消结果不能打断新操作", async () => {
    let finishFirst!: (detail: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finishFirst = resolve; });
    const secondAccount = { ...accounts[1], status: "WAITING" };
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([
      { account: accounts[0], order: { id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", account_id: 1, account_status: "WAITING", status: "ACTIVE" } },
      { account: secondAccount, order: { id: 22, order_no: "TH0002", order_type: "TH", trade_date: "2026-10-15", account_id: 2, account_status: "WAITING", status: "ACTIVE" } },
    ]) as never);
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 21 ? first : Promise.resolve({ account: secondAccount, orders: [] } as never));
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "取消" }));
    await ui.click(within(screen.getByText("acc-2").closest("tr")!).getByRole("button", { name: "售出" }));
    expect(screen.queryByText("正在读取资料…")).toBeNull();
    expect(await screen.findByRole("dialog", { name: "售出提号账号" })).toBeInTheDocument();
    await act(async () => finishFirst({ account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [] }] } as never));
    expect(screen.queryByRole("dialog", { name: /取消入库登记/ })).toBeNull();
    expect(screen.getByRole("dialog", { name: "售出提号账号" })).toBeInTheDocument();
  });

  it("库存取消提交中重复确认只发送一次", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.inventoryOffsale>>) => void;
    vi.mocked(ordersApi.inventoryOffsale).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [] }] } as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "取消" }));
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    fireEvent.change(within(modal).getByLabelText("取消原因"), { target: { value: "取消交易" } });
    const form = within(modal).getByLabelText("取消原因").closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    expect(within(modal).getByLabelText("取消原因")).toBeDisabled();
    fireEvent.submit(form);
    await act(async () => { await Promise.resolve(); });
    expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true }));
  });

  it("旧库存取消失败时不会把错误写进新的页面操作", async () => {
    let fail!: (error: Error) => void;
    vi.mocked(ordersApi.inventoryOffsale).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [] }] } as never);
    const setError = vi.fn();
    const notifyError = vi.spyOn(appMessage, "error");
    function Probe() {
      const [, setExpanded] = useState<Key[]>([]);
      const actions = useInventoryActions({
        load: async () => undefined, setError,
        loadActionExecution: loadStandaloneActionExecution,
        loadOrderExecution: async () => null, loadEditorExecution: async () => null,
        removeFromInventory: () => undefined, expandTo: setExpanded,
        editorOpenEditor: async () => true,
        editorCancelInlineEdit: () => undefined, editorCancelPendingOpen: () => undefined,
        editorIsSaving: () => false, editorSaveInline: async () => undefined, inlineEditId: null,
      });
      return <><button onClick={() => void actions.openVoid(accounts[0] as Account)}>取消甲</button>
        <button onClick={() => void actions.submitVoid({ amount: "0", pool_id: 3, reason: "取消交易" })}>确认</button>
        <button onClick={actions.invalidatePendingActions}>切换操作</button>
        <span>{actions.voidTarget ? "已打开取消" : "未打开取消"}</span><Form form={actions.voidForm} /></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "取消甲" }));
    await screen.findByText("已打开取消");
    await ui.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "切换操作" }));
    await act(async () => fail(new Error("取消失败")));
    expect(setError).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/HS-2026-0001：.*取消失败/));
    notifyError.mockRestore();
  });

});
