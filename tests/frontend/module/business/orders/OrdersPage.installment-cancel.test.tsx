import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { OrdersPage } from "@/business/OrdersPage";
import { MobileOrdersList } from "@h5/business/orders/ledger/MobileOrdersList";
import { defaultOperatorUserIds } from "@/business/shared/order_detail/editing/editor-utils";
import { CashflowModal } from "@/finance/cashflow/CashflowModal";
import { createOrderCashflow } from "@/finance/cashflow/cashflow-service";
import type { CashflowTarget } from "@/finance/cashflow/types";

import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { installmentsApi } from "@/shared/api/installments.api";
const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<import("@/shared/api/types/installments").Installment[]>>();
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { customersApi, counterpartiesApi } from "@/shared/api/customers.api";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { poolsApi } from "@/shared/api/pools.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { allFormFields, seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { installmentTotals, orderLedgerSummary, pageResponse, profitAllocationResponse } from "@fixtures/api-responses";
import { today } from "@/shared/lib/format";
import * as format from "@/shared/lib/format";
import * as client from "@/shared/api/client";
import type { Installment, InstallmentCancelResult } from "@/shared/api/types/installments";
import type { Order } from "@/shared/api/types/orders";
import type { ProfitAllocation } from "@/shared/api/types/profitAllocation";
import type { Pool } from "@/shared/api/types/finance";

let ui: ReturnType<typeof userEvent.setup>;


vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/notifications.api");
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
vi.mock("@/shared/api/stocks.api");;

// 操作流只验证订单台账与分期入口；库存面板由 InventoryPanel 专项测试覆盖。
vi.mock("@/business/inventory/InventoryPanel", () => ({
  InventoryPanel: ({ active = true, createAction }: { active?: boolean; createAction?: import("react").ReactNode }) => active ? <div data-testid="inventory-panel-test-stub"><div className="ant-card-head">库存中心{createAction}</div></div> : null,
}));

// openAllocations 会调用 api.get("/users") 拉取收益人；normalizeError 必须保留真实实现。
vi.mock("@/shared/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/api/client")>();
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
    currentUser: vi.fn(),
  };
});
// 订单页的台账编排与分期入口保留真实组件；库存面板本身由独立专项覆盖。

// CreateBusinessModal 用桩替换：暴露 open/onClose/onCreated 三个口，用于覆盖回调分支。
vi.mock("@/business/shared/order-create/CreateBusinessModal", () => ({
  CreateBusinessModal: (props: {
    open: boolean;
    onClose: () => void;
    onCreated: () => Promise<void>;
    initialOrderType?: string;
  }) =>
    props.open ? (
      <div data-testid="create-stub">
        <button type="button" onClick={props.onClose}>关闭新建弹窗</button>
        <button type="button" onClick={() => { props.onClose(); void props.onCreated(); }}>模拟新建成功</button>
      </div>
    ) : null,
}));

// 本文件局部覆盖 rc-motion：尊重传入的 visible（open=false 时弹层真正卸载），
// 使受控 Dropdown「选中后收起」在 jsdom 中可被观测（否则会落到全局 motion-stub 的
// 强制 visible:true，弹层永远残留、aria-expanded 恒为 null，无法判定收起）。
// 注意：打开的 Modal/下拉仍按 open=true 渲染内容，不影响其余用例。
vi.mock("rc-motion", async () => {
  const React = await import("react");
  const CSSMotion = React.forwardRef<unknown, any>(function CSSMotion(
    { children, visible, ...rest },
    ref,
  ) {
    const isVisible = visible !== undefined ? Boolean(visible) : true;
    if (!isVisible) return null;
    const content =
      typeof children === "function"
        ? children({ ...rest, visible: true }, ref)
        : children;
    if (React.isValidElement(content) && ref) {
      return React.cloneElement(content as React.ReactElement<any>, { ref });
    }
    return (content ?? null) as React.ReactNode;
  });
  const CSSMotionList = React.forwardRef<unknown, any>(function CSSMotionList(props, _ref) {
    const { keys = [], children, className, style } = props;
    const parsed = (Array.isArray(keys) ? keys : []).map((k: any) =>
      k && typeof k === "object" ? k : { key: k },
    );
    const items = parsed.map((item: any, index: number) => {
      const nodeRef = React.createRef<unknown>();
      const rendered =
        typeof children === "function"
          ? children({ ...item, index }, nodeRef)
          : children;
      return (
        <React.Fragment key={item?.key ?? index}>
          {rendered ?? null}
        </React.Fragment>
      );
    });
    return <div className={className} style={style}>{items}</div>;
  });
  const Provider = ({ children }: { children?: React.ReactNode }) => children ?? null;
  return { CSSMotion, CSSMotionList, Provider, default: CSSMotion };
});

const order1: Order = {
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
const order2: Order = {
  id: 2,
  order_no: "DG-2026-0002",
  order_type: "DG",
  trade_date: "2026-10-02",
  status: "COMPLETED",
  business_mode: "DISTRIBUTION",
  profit_allocation_allowed: true,
};
const order3: Order = {
  id: 3,
  order_no: "HS-2026-0003",
  order_type: "HS",
  trade_date: "2026-10-03",
  status: "ACTIVE",
  // 取消走分期分支需要活跃分期状态，否则会落到普通订单取消弹窗。
  installment_status: "ACTIVE",
  sale_amount: "12000.00",
  installment_principal: "12000.00",
  installment_paid: "3000.00",
  installment_periods: 6,
};
const orders = [order1, order2];
const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

const installment: Installment = {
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
const installmentCancelResult: InstallmentCancelResult = {
  installment,
  order_status: "CANCELLED",
  refund_amount: "3000.00",
};

// 按人头自由分配的存量数据：不带 allocation_type 时弹窗走「按人」视图。
const allocationRows: ProfitAllocation[] = [
  { id: 1, order_id: 1, user_id: 9, role: "OWNER", allocation_type: null, allocation_rate: "40" },
];
// 按操作四项的存量数据：带 allocation_type 时弹窗走「买号/售出/运营/公司」视图。
const actionAllocationRows: ProfitAllocation[] = [
  { id: 1, order_id: 1, user_id: null, role: "BUYER", allocation_type: "BUY", allocation_rate: "30" },
  { id: 2, order_id: 1, user_id: null, role: "SALES", allocation_type: "SELL", allocation_rate: "40" },
  { id: 3, order_id: 1, user_id: 9, role: "SERVICE", allocation_type: "OPERATION", allocation_rate: "20" },
  { id: 4, order_id: 1, user_id: null, role: "OWNER", allocation_type: "COMPANY", allocation_rate: "10" },
];

beforeEach(() => {
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue([]);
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
    { id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" },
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
  vi.mocked(client.currentUser).mockResolvedValue({ id: 9, username: "lisi", role: "operator", display_name: "李四" });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
});

async function openLedger(user = "admin") {
  // 该操作流校验当前用户会被默认带入操作人；显式开启真实会话同步，
  // 其余组件测试仍保持默认隔离本地后端。
  renderLight(<OrdersPage />, { user, syncDevUser: true });
  await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
  // 全量多 worker 并发时台账加载可能超过 waitFor 默认 1s，显式放宽避免负载型 flake；
  // 断言内容不变（仍须渲染出行），只是给慢加载足够时间。
  await waitFor(() => expect(document.querySelector("tbody tr")).toBeTruthy(), { timeout: 10_000 });
}

function tableRow(orderNo: string): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  return rows.find((row) => row.textContent?.includes(orderNo))!;
}

async function openRowMenu(orderNo: string, item: string) {
  fireEvent.click(within(tableRow(orderNo)).getByRole("button", { name: item }));
}

async function modalOf(titlePattern: RegExp): Promise<HTMLElement> {
  return (await screen.findByText(titlePattern)).closest(".ant-modal-content") as HTMLElement;
}

/** 默认 Modal 的 OK 文案受 ConfigProvider locale 影响（并非稳定为「确定」），
 *  故按 antd 结构直接取 footer 主按钮；cancel 弹窗因显式 okText 仍用名称定位。 */
async function clickModalOk(modal: HTMLElement) {
  const ok = modal.querySelector(".ant-modal-footer .ant-btn-primary") as HTMLElement | null;
  expect(ok).not.toBeNull();
  fireEvent.click(ok!);
}

describe("OrdersPage：操作与筛选分支", () => {
  it("取消：分期订单按合约取消并提示退款金额", async () => {
    vi.mocked(installmentsApi.cancel).mockRejectedValueOnce(new Error("退款服务不可用"));
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "提前结清");
    // 分期取消要求实际退款金额与退款账户，金额须不超过已收款。
    await ui.type(within(modal).getByLabelText("实际退款金额"), "3000");
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    fireEvent.click(screen.getByRole("button", { name: /确认取消/ }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledWith(11, expect.objectContaining({ reason: "提前结清" }), expect.any(String), "ORDER"));
    expect(await within(modal).findByText("退款服务不可用")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /确认取消/ }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledTimes(2));
    // money() 走千分位格式化
    expect(message.success).toHaveBeenCalledWith(expect.stringContaining("退款已登记：¥3,000.00"));
  });

  it("取消分期提交期间锁定取消原因", async () => {
    let finish!: (value: Awaited<ReturnType<typeof installmentsApi.cancel>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof installmentsApi.cancel>>>((resolve) => { finish = resolve; });
    vi.mocked(installmentsApi.cancel).mockReturnValueOnce(pending);
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "退款取消");
    await ui.type(within(modal).getByLabelText("实际退款金额"), "3000");
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    await ui.click(within(modal).getByRole("button", { name: /确认取消/ }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledTimes(1));
    try { expect(within(modal).getByLabelText("取消原因")).toBeDisabled(); }
    finally { await act(async () => { finish({} as never); await pending; }); }
  });

  it("取消分期订单时继续查找后续页的有效合约", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    const history = Array.from({ length: 500 }, (_, id) => ({ ...installment, id: 1000 + id, status: "CANCELLED" }));
    vi.mocked(installmentsApi.page)
      .mockResolvedValueOnce(pageResponse(history, { total: 501, limit: 500, offset: 0 }) as never)
      .mockResolvedValueOnce(pageResponse([installment], { total: 501, limit: 500, offset: 500 }) as never);
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    expect(await modalOf(/取消 · INS-1/)).toBeVisible();
    expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ order_id: 3, limit: 500, offset: 500 }));
  });

  it("取消分期订单遇到不完整分页时提示重试", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    vi.mocked(installmentsApi.page).mockResolvedValueOnce(pageResponse([], { total: 1, limit: 500, offset: 0 }));
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分期合约读取不完整，请重试"));
    expect(screen.queryByRole("dialog", { name: /取消 · INS-1/ })).toBeNull();
  });

  it("取消分期订单遇到缺失总数的分页时停止查找", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    vi.mocked(installmentsApi.page)
      .mockResolvedValueOnce({ items: [{ ...installment, status: "CANCELLED" }] } as never)
      .mockResolvedValueOnce(pageResponse([], { total: 0, limit: 500 }));
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分期合约读取不完整，请重试"));
    expect(installmentsApi.page).toHaveBeenCalledTimes(1);
  });

  it("订单入口取消分期提交所有板块字段并过滤空值", async () => {
    const fields = [...allFormFields(),
      { id: 901, order_type_code: "INVCANCEL", field_key: "receipt", label: "取消凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: "INVCANCEL", field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ];
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => fields.filter((field) => field.order_type_code === scope));
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "客户取消");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    // 自定义字段已渲染即证明其参与表单；旧的 business-form-layout-1x5 class 已下线。
    await ui.type(within(modal).getByLabelText("实际退款金额"), "3000");
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await clickModalOk(modal);
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledWith(11,
      expect.objectContaining({ reason: "客户取消", form_extra: { receipt: "凭据A" } }), expect.any(String), "ORDER"));
  });

  it("取消：分期订单无可用合约时提示", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(order3);
    installmentListFixture.mockResolvedValue([{ ...installment, status: "CANCELLED" }]);
    await openLedger();
    await openRowMenu("HS-2026-0003", "取消");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("未找到可取消的分期合约"));
  });

});
