import { fireEvent, screen, waitFor, waitForElementToBeRemoved, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { OrdersPage } from "@/business/OrdersPage";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { poolsApi } from "@/shared/api/pools.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { orderCashflowDetails, installmentTotals, orderLedgerSummary, pageResponse, profitAllocationResponse } from "@fixtures/shared/api/api-responses";
import * as client from "@/shared/api/client";
import type { Installment, InstallmentCancelResult } from "@/shared/api/types/installments";
import type { Order } from "@/shared/api/types/orders";
import type { ProfitAllocation } from "@/shared/api/types/profitAllocation";

export const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<Installment[]>>();
export let ui: ReturnType<typeof userEvent.setup>;

export const order1: Order = {
  id: 1,
  order_no: "HS-2026-0001",
  order_type: "HS",
  trade_date: "2026-10-01",
  status: "ACTIVE",
  business_mode: "SELF",
  account_game_type: "原神",
  account_game_account: "seller-001",
  account_status: "WAITING",
  party_name: "卖家甲",
  party_source: "同行推荐",
  sale_amount: "1234.00",
  last_event_type: "BUY",
  sale_at: "2026-10-02T16:45:00",
  account_id: 5,
  profit_allocation_allowed: true,
};
export const order2: Order = {
  id: 2,
  order_no: "DG-2026-0002",
  order_type: "DG",
  trade_date: "2026-10-02",
  status: "COMPLETED",
  business_mode: "DISTRIBUTION",
  profit_allocation_allowed: true,
};
export const order3: Order = {
  id: 3,
  order_no: "HS-2026-0003",
  order_type: "HS",
  trade_date: "2026-10-03",
  status: "ACTIVE",
  sale_amount: "12000.00",
  installment_principal: "12000.00",
  installment_paid: "3000.00",
  installment_periods: 6,
};
export const orders = [order1, order2];
export const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

export const installment: Installment = {
  id: 11,
  inst_no: "INS-1",
  order_id: 3,
  contract_type: "INSTALLMENT",
  principal: "12000.00",
  down_payment: "0.00",
  service_fee: "0.00",
  periods: 6,
  per_period_service_fee: "0.00",
  per_period: "2000.00",
  paid_amount: "3000.00",
  total_receivable: "12000.00",
  remaining_receivable: "12000.00",
  status: "ACTIVE",
  display_status: "ACTIVE",
  operation_operators: [],
  order: {
    id: 3,
    order_no: "HS-2026-0003",
    order_type: "HS",
    trade_date: "2026-10-03",
  },
  schedules: [],
  dispositions: [],
  available_actions: ["pay", "cancel", "settle_early", "default"],
};
export const installmentCancelResult: InstallmentCancelResult = {
  installment,
  order_status: "CANCELLED",
  refund_amount: "3000.00",
};

// 按人头自由分配的存量数据：不带 allocation_type 时弹窗走「按人」视图。
export const allocationRows: ProfitAllocation[] = [
  { id: 1, order_id: 1, user_id: 9, role: "OWNER", allocation_type: null, allocation_rate: "40" },
];
// 按操作四项的存量数据：带 allocation_type 时弹窗走「买号/售出/运营/公司」视图。
export const actionAllocationRows: ProfitAllocation[] = [
  { id: 1, order_id: 1, user_id: null, role: "BUYER", allocation_type: "BUY", allocation_rate: "30" },
  { id: 2, order_id: 1, user_id: null, role: "SALES", allocation_type: "SELL", allocation_rate: "40" },
  { id: 3, order_id: 1, user_id: 9, role: "SERVICE", allocation_type: "OPERATION", allocation_rate: "20" },
  { id: 4, order_id: 1, user_id: null, role: "OWNER", allocation_type: "COMPANY", allocation_rate: "10" },
];

beforeEach(() => {
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails());
  vi.mocked(customersApi.options).mockResolvedValue([]);
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse(orders));
  vi.mocked(ordersApi.ledgerSummary).mockResolvedValue(orderLedgerSummary({
    total_count: orders.length,
    status_counts: { ACTIVE: 1, COMPLETED: 1, CANCELLED: 0 },
    type_counts: { HS: 1, DG: 1 },
    game_types: ["原神"],
  }));
  vi.mocked(orderTypesApi.list).mockResolvedValue(types);
  vi.mocked(poolsApi.list).mockResolvedValue([
    { id: 7, code: "HJ_INVEST", name: "投资款荷包", status: "ACTIVE" },
  ]);
  vi.mocked(ordersApi.get).mockResolvedValue(order1);
  vi.mocked(notificationsApi.markReadBatch).mockResolvedValue({ read_ids: [12], read_at: "2026-11-23T10:00:00", next_read_id: null });
  vi.mocked(ordersApi.executionDetail).mockResolvedValue({
    account: { id: order1.account_id, stock_no: "KU_00001", game_account: "seller-001", game_type: "原神", status: "WAITING", inventory_type: "RECOVERY" },
    orders: [{ active_consignments: [], order_id: order1.id, order_no: order1.order_no, order_type: order1.order_type, trade_date: order1.trade_date, status: order1.status, events: [] }],
    finance_summary: { total_income: "0", total_expense: "0", net_profit: "0" },
  } as never);
  vi.mocked(ordersApi.cancel).mockResolvedValue({ ...order1, status: "CANCELLED" });
  vi.mocked(ordersApi.inventoryOffsale).mockResolvedValue({ ok: true });
  vi.mocked(ordersApi.postEvent).mockResolvedValue({
    event: { id: 2, event_no: "EV-2", order_id: 1, event_type: "CANCEL", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, cancellable_amount: "0.00" },
    installment: { id: 11, inst_no: "INS-1", status: "CANCELLED" },
    cash_flows: [],
    warnings: [],
  } as never);
  vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse(allocationRows, { order_profit: "5000.00" }));
  vi.mocked(profitAllocationApi.set).mockResolvedValue(profitAllocationResponse(allocationRows, { order_profit: "5000.00" }));
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 9, username: "lisi", display_name: "李四", is_active: true },
    { id: 11, username: "recovery", display_name: "回收员", is_active: true },
    { id: 22, username: "seller", display_name: "售出员", is_active: true },
    { id: 33, username: "operator", display_name: "运营员", is_active: true },
  ]);
  installmentListFixture.mockResolvedValue([installment]);
  vi.mocked(installmentsApi.page).mockImplementation(async ({ limit, offset, sort_desc, ...filters }) => {
    const rows = await installmentListFixture(filters);
    const sorted = [...rows].sort((a, b) => sort_desc ? b.id - a.id : a.id - b.id);
    return pageResponse(sorted.slice(offset, offset + limit), { total: sorted.length, limit, offset });
  });
  vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals());
  vi.mocked(installmentsApi.cancel).mockResolvedValue(installmentCancelResult);
  vi.mocked(client.currentUser).mockImplementation(async () => {
    const alias = client.currentDevUser();
    return { id: 9, username: "lisi", role: alias === "admin" ? "CUSTOM_SUPER_ADMIN" : alias.toUpperCase(), display_name: "李四" };
  });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
});

export async function openLedger(user = "admin") {
  // 该操作流校验当前用户会被默认带入操作人；显式开启真实会话同步，
  // 其余组件测试仍保持默认隔离本地后端。
  renderLight(<OrdersPage />, { user, syncDevUser: true });
  await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
  // 全量多 worker 并发时台账加载可能超过 waitFor 默认 1s，显式放宽避免负载型 flake；
  // 断言内容不变（仍须渲染出行），只是给慢加载足够时间。
  await waitFor(() => expect(document.querySelector("tbody tr")).toBeTruthy(), { timeout: 10_000 });
}

export function tableRow(orderNo: string): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  return rows.find((row) => row.textContent?.includes(orderNo))!;
}

export async function openRowMenu(orderNo: string, item: string | RegExp) {
  const row = within(tableRow(orderNo));
  const primary = row.queryByRole("button", { name: item });
  if (primary) {
    fireEvent.click(primary);
    return;
  }
  fireEvent.click(row.getByRole("button", { name: "更多" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

export async function modalOf(titlePattern: RegExp): Promise<HTMLElement> {
  // 首次按需导入表单时，先等模块就绪。标题和业务数据仍使用原有等待时限。
  const opening = screen.queryByText("正在打开表单…");
  if (opening) await waitForElementToBeRemoved(opening, { timeout: 15_000 });
  return (await screen.findByText(titlePattern)).closest(".ant-modal-content") as HTMLElement;
}

/** 默认 Modal 的 OK 文案受 ConfigProvider locale 影响（并非稳定为「确定」），
 *  故按 antd 结构直接取 footer 主按钮；cancel 弹窗因显式 okText 仍用名称定位。 */
export async function clickModalOk(modal: HTMLElement) {
  const ok = modal.querySelector(".ant-modal-footer .ant-btn-primary") as HTMLElement | null;
  expect(ok).not.toBeNull();
  fireEvent.click(ok!);
}
