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
// 按操作四项的存量数据：带 allocation_type 时弹窗走「入库/售出/运营/公司」视图。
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

describe("OrdersPage：订单分润", () => {
  it("首次配置直接填写，已有分润须点击编辑并可取消或保存", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(profitAllocationResponse([]));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    expect(within(first).queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
    expect(within(first).getByRole("button", { name: "确定" })).toBeVisible();
    fireEvent.click(first.querySelector(".ant-modal-close") as HTMLElement);
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("HS-2026-0001", "分润配置");
    const saved = await modalOf(/分润 · HS-2026-0001/);
    expect(within(saved).getByRole("button", { name: "编辑" })).toBeVisible();
    expect(within(saved).queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
    const rate = within(saved).getAllByLabelText("比例")[0];
    const original = (rate as HTMLInputElement).value;
    expect(rate).toBeDisabled();
    await ui.click(within(saved).getByRole("button", { name: "编辑" }));
    expect(rate).toBeEnabled();
    expect(within(saved).getByRole("button", { name: "保存" })).toBeVisible();
    fireEvent.change(rate, { target: { value: "20" } });
    await ui.click(within(saved).getByRole("button", { name: "取消" }));
    expect(within(saved).getAllByLabelText("比例")[0]).toBeDisabled();
    expect(within(saved).getAllByLabelText("比例")[0]).toHaveValue(original);
    expect(within(saved).getByRole("button", { name: "编辑" })).toBeVisible();
    expect(profitAllocationApi.set).not.toHaveBeenCalled();
    await ui.click(within(saved).getByRole("button", { name: "编辑" }));
    await ui.click(within(saved).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledOnce());
  });
  it("分润入口以服务端许可为准，缺少许可时不按售出状态推断", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { ...order1, sale_at: "2026-10-03T00:00:00", profit_allocation_allowed: undefined },
      { ...order3, id: 4, order_no: "HS-2026-0004", status: "INSTALLMENT", profit_allocation_allowed: true },
    ]));
    await openLedger();
    expect(within(tableRow("HS-2026-0001")).getByRole("button", { name: "分润配置" })).toBeDisabled();
    expect(within(tableRow("HS-2026-0004")).getByRole("button", { name: "分润配置" })).toBeEnabled();
  });
  it("分润超额时提示待调整并允许重新配置", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      needs_adjustment: true,
    } as never));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText(/待调整：订单利润变化/)).toBeInTheDocument();
    expect(modal.querySelector(".ant-modal-footer .ant-btn-primary")).toBeEnabled();
  });
  it("分期未结束时禁用分润入口，结清后允许分润", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { ...order3, status: "INSTALLMENT", sale_at: "2026-10-03T00:00:00", installment_status: "ACTIVE",
        profit_allocation_allowed: false, profit_allocation_block_reason: "分期结束后才能配置分润" },
      { ...order3, id: 4, order_no: "HS-2026-0004", status: "INSTALLMENT", sale_at: "2026-10-03T00:00:00",
        installment_status: "SETTLED", profit_allocation_allowed: true },
    ]));
    await openLedger();
    expect(within(tableRow("HS-2026-0003")).getByRole("button", { name: "分润配置" })).toBeDisabled();
    expect(within(tableRow("HS-2026-0004")).getByRole("button", { name: "分润配置" })).toBeEnabled();
  });

  it("从分润消息打开未结束的分期订单时提示原因并禁止保存", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      allocation_allowed: false, allocation_block_reason: "分期结束后才能配置分润",
    } as never));
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order1.id} />, { user: "admin", syncDevUser: true });
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText("分期结束后才能配置分润")).toBeInTheDocument();
    expect(modal.querySelector(".ant-modal-footer .ant-btn-primary")).toBeDisabled();
  });

  it("分润消息直接打开不在当前页的订单，弹窗打开后才标记已读", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order1]));
    let finish!: (order: Order) => void;
    vi.mocked(ordersApi.get).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order2.id} initialAllocationNotificationId={12} />, { user: "admin", syncDevUser: true });
    await waitFor(() => expect(ordersApi.get).toHaveBeenCalledWith(order2.id));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    await act(async () => { finish(order2); });
    await modalOf(/分润 · DG-2026-0002/);
    await waitFor(() => expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([12], "latest"));
  });

  it.each(["关闭", "保存"])("从工作台消息%s分润弹窗时返回来源页", async (action) => {
    const onExit = vi.fn();
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order1.id}
      onAllocationExit={onExit} />, { user: "admin" });
    const modal = await modalOf(/分润 · HS-2026-0001/);
    if (action === "保存") {
      await ui.click(within(modal).getByRole("button", { name: "编辑" }));
      await clickModalOk(modal);
      await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    } else {
      fireEvent.click(modal.querySelector(".ant-modal-close")!);
    }
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
  });

  it("分润消息目标加载失败时保持未读", async () => {
    vi.mocked(ordersApi.get).mockRejectedValueOnce(new Error("订单不可见"));
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order2.id} initialAllocationNotificationId={12} />, { user: "admin", syncDevUser: true });
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("订单不可见")));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });
  it("分润弹窗复用不残留 form_extra：取消后打开另一单，自定义字段清空", async () => {
    // 注入一个 ALLOCATION scope 的自定义字段：CustomFieldSection 只渲染 is_custom && is_active。
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      ...allFormFields(),
      {
        id: 9001,
        order_type_code: "ALLOCATION",
        field_key: "alloc_note",
        label: "分润备注",
        field_type: "TEXT",
        options: [],
        required: false,
        is_active: true,
        sort_order: 99,
        locked: false,
        is_custom: true,
        section: "EXTRA",
        note: null,
      },
    ] as never);

    await openLedger();
    // openAllocations 会按 id 重拉订单；默认桩恒返回 order1，这里按 id 分流才能拿到第二单的标题。
    vi.mocked(ordersApi.get).mockImplementation(async (id) => (id === 2 ? order2 : order1));
    // 第一单：填自定义字段后取消（不 reset 会留在被复用的 allocationForm store 里）。
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    // 字段配置按 scope 异步加载，必须等自定义字段渲染出来。
    await ui.type(await within(first).findByLabelText("分润备注"), "上一单的残留值");
    // 默认 Modal 的取消文案受 ConfigProvider locale 影响，按结构取 X 关闭按钮。
    fireEvent.click(first.querySelector(".ant-modal-close") as HTMLElement);
    // antd Modal 默认不销毁内容，关闭后 DOM 仍隐藏保留；等它隐藏后再开第二单。
    await waitFor(() => expect(first).not.toBeVisible());

    await openRowMenu("DG-2026-0002", "分润配置");
    const second = await modalOf(/分润 · DG-2026-0002/);
    await waitFor(() => expect(within(second).getByLabelText("分润备注")).toHaveValue(""));
  });

  it("规则 1 的公司分润比例可按订单修改", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "500.00", company_rate: "25.00", company_rate_editable: true,
    } as never));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const companyRate = within(modal).getByLabelText("公司分润比例");
    expect(companyRate).toHaveValue("25.00");
    fireEvent.change(companyRate, { target: { value: "30" } });
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ allocation_type: "COMPANY", allocation_rate: "30" }),
    ]), undefined, false, "500.00", true, { allocation_type: "SELL", user_id: 9 }));
  });

  it("规则 1 未配置公司比例时显示未配置并要求手动填写", async () => {
    const result = profitAllocationResponse([], {
      order_profit: "500.00", company_rate: null, allocatable_profit: null, company_rate_editable: true,
    } as never);
    result.form_rows.find((row) => row.allocation_type === "COMPANY")!.allocation_rate = "";
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText("公司比例未配置，请填写；未分配的份额自动分给最后配置的人员。" )).toBeInTheDocument();
    expect(within(modal).getByLabelText("公司分润比例")).toHaveValue("");
    await clickModalOk(modal);
    expect(await within(modal).findByText("请填写公司分润比例")).toBeInTheDocument();
    expect(profitAllocationApi.set).not.toHaveBeenCalled();
  });

  it("售出日期没有规则时显示未配置并禁止保存分润", async () => {
    const result = profitAllocationResponse([], {
      order_profit: "500.00", company_rate: null, allocatable_profit: null,
      company_rate_editable: false, rule_configured: false, profit_rule: null,
    } as never);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText("该订单售出日期未配置分润规则，请先在设置中配置有效期。" )).toBeInTheDocument();
    expect(modal.querySelector(".ant-modal-footer .ant-btn-primary")).toBeDisabled();
    expect(profitAllocationApi.set).not.toHaveBeenCalled();
  });

  it("零利润订单修改比例时保持金额为零并按比例保存", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "0.00", allocatable_profit: "0.00",
      totals_by_type: { BUY: { allocation_amount: "0.00", allocation_rate: "60.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const rates = within(modal).getAllByLabelText("比例");
    fireEvent.change(rates[0], { target: { value: "55" } });
    fireEvent.change(rates[1], { target: { value: "5" } });
    expect(within(modal).getAllByLabelText("金额")[0]).toHaveValue("0.00");
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ allocation_type: "BUY", allocation_rate: "55", allocation_amount: "0.00" }),
    ]), undefined, false, "0.00", true, { allocation_type: "SELL", user_id: 9 }));
  });

  it("公司比例为 100% 但订单有利润时，仍按金额提交", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "500.00", allocatable_profit: "0.00", company_rate: "100.00",
      totals_by_type: { BUY: { allocation_amount: "0.00", allocation_rate: "0.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await clickModalOk(await modalOf(/分润 · HS-2026-0001/));
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ allocation_type: "BUY", allocation_rate: "0.00", allocation_amount: "0.00" }),
    ]), undefined, false, "500.00", false, { allocation_type: "SELL", user_id: 9 }));
  });

  it("打开分润配置直接展示后端汇总金额与比例，不逐行换算", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      totals_by_type: { BUY: { allocation_amount: "100.00", allocation_rate: "20.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getAllByLabelText("金额")[0]).toHaveValue("100.00");
    expect(within(modal).getAllByLabelText("比例")[0]).toHaveValue("20.00");
  });

  it("分润比例和金额按后端总利润即时双向换算，不请求换算接口", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "500.00", allocatable_profit: "300.00",
      totals_by_type: { BUY: { allocation_amount: "100.00", allocation_rate: "20.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const amount = within(modal).getAllByLabelText("金额")[0];
    const rate = within(modal).getAllByLabelText("比例")[0];
    expect(rate).not.toHaveAttribute("readonly");
    await act(async () => { fireEvent.change(rate, { target: { value: "25" } }); });
    expect(amount).toHaveValue("125.00");
    await act(async () => { fireEvent.change(amount, { target: { value: "100.00" } }); });
    expect(rate).toHaveValue("20.00");
  });

  it("利润变化导致保存冲突时保留分润草稿", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], { order_profit: "500.00" }));
    vi.mocked(profitAllocationApi.set).mockRejectedValueOnce(new Error("订单利润已变化，请重新打开分润配置"));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    fireEvent.change(within(modal).getAllByLabelText("比例")[0], { target: { value: "20" } });
    await clickModalOk(modal);
    expect(await within(modal).findByText(/订单利润已变化，请重新打开分润配置/)).toBeVisible();
    expect(modal).toBeVisible();
    expect(within(modal).getAllByLabelText("金额")[0]).toHaveValue("100.00");
  });

  it("连续打开不同订单的分润配置，较晚返回的汇总不能覆盖当前订单", async () => {
    let finishFirst!: (result: Awaited<ReturnType<typeof profitAllocationApi.allocations>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof profitAllocationApi.allocations>>>((resolve) => { finishFirst = resolve; });
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    vi.mocked(profitAllocationApi.allocations).mockImplementation((id) => id === 1 ? first : Promise.resolve(profitAllocationResponse([], {
      totals_by_type: { BUY: { allocation_amount: "200.00", allocation_rate: "20.00" } },
    })));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(profitAllocationApi.allocations).toHaveBeenCalledWith(1));
    await openRowMenu("DG-2026-0002", "分润配置");
    const modal = await modalOf(/分润 · DG-2026-0002/);
    await act(async () => finishFirst(profitAllocationResponse([], {
      totals_by_type: { BUY: { allocation_amount: "100.00", allocation_rate: "10.00" } },
    })));
    expect(within(modal).getAllByLabelText("金额")[0]).toHaveValue("200.00");
    expect(within(modal).getAllByLabelText("比例")[0]).toHaveValue("20.00");
  });

  it("分润汇总读取失败时提示错误且不打开弹窗", async () => {
    vi.mocked(profitAllocationApi.allocations).mockRejectedValueOnce(new Error("汇总读取失败"));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("汇总读取失败")));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it("分润口径缺失时提示错误且不打开弹窗", async () => {
    const incomplete = profitAllocationResponse([]);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce({ ...incomplete, company_rate: undefined } as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it("分润接口返回空值时提示数据异常且不打开弹窗", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(null as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it.each([
    ["company_rate", "not-a-rate"],
    ["company_rate", "101.00"],
    ["allocatable_profit", "not-money"],
  ] as const)("分润响应的 %s 值 %s 无效时拒绝编辑", async (key, value) => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce({ ...profitAllocationResponse([]), [key]: value });
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it.each(["缺少动作行", "重复动作行"])("分润响应%s时拒绝编辑", async (problem) => {
    const result = profitAllocationResponse([]);
    result.form_rows = problem === "缺少动作行" ? result.form_rows.slice(0, 3) : [...result.form_rows.slice(0, 3), result.form_rows[0]];
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it.each(["allocation_rate", "allocation_amount"] as const)("分润表单行的 %s 格式错误时拒绝编辑", async (key) => {
    const result = profitAllocationResponse([]);
    result.form_rows[0][key] = "invalid";
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it.each(["已选人员", "候选人员"])("分润响应中的%s ID 无效时拒绝编辑", async (field) => {
    const result = profitAllocationResponse([]);
    if (field === "已选人员") result.form_rows[0].employee_ids = [0];
    else result.action_candidates.BUY = [-1];
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
  });

  it.each(["allocation_allowed", "rule_configured", "company_rate_editable", "needs_adjustment"] as const)(
    "分润响应缺少 %s 时拒绝打开编辑弹窗", async (key) => {
      const result = { ...profitAllocationResponse([]), allocation_allowed: true, rule_configured: true,
        company_rate_editable: false, needs_adjustment: false, [key]: undefined };
      vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(result as never);
      await openLedger();
      await openRowMenu("HS-2026-0001", "分润配置");
      await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
      expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
    },
  );

  it("金额输入无效时清空旧比例，有效后即时恢复", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "500.00",
      totals_by_type: { BUY: { allocation_amount: "100.00", allocation_rate: "10.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const amount = within(modal).getAllByLabelText("金额")[0];
    const rate = within(modal).getAllByLabelText("比例")[0];
    expect(amount.closest(".money-input")).toHaveTextContent("¥");
    expect(amount).toHaveAttribute("inputmode", "decimal");
    expect(rate).toHaveValue("10.00");
    await act(async () => { fireEvent.change(amount, { target: { value: "-" } }); });
    expect(rate).toHaveValue("");
    await act(async () => { fireEvent.change(amount, { target: { value: "200.00" } }); });
    expect(rate).toHaveValue("40.00");
  });

  it("关闭分润弹窗后，新订单按自己的利润换算", async () => {
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    vi.mocked(profitAllocationApi.allocations).mockImplementation(async (id) => profitAllocationResponse([], {
      order_profit: id === 1 ? "500.00" : "1000.00",
      totals_by_type: id === 1 ? {} : { BUY: { allocation_amount: "200.00", allocation_rate: "20.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    const amount = within(first).getAllByLabelText("金额")[0];
    await act(async () => { fireEvent.change(amount, { target: { value: "100.00" } }); });
    expect(within(first).getAllByLabelText("比例")[0]).toHaveValue("20.00");
    fireEvent.click(first.querySelector(".ant-modal-close") as HTMLElement);
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("DG-2026-0002", "分润配置");
    const second = await modalOf(/分润 · DG-2026-0002/);
    expect(within(second).getAllByLabelText("比例")[0]).toHaveValue("20.00");
    await act(async () => { fireEvent.change(within(second).getAllByLabelText("比例")[0], { target: { value: "50" } }); });
    expect(within(second).getAllByLabelText("金额")[0]).toHaveValue("500.00");
  });

  it("上一单保存完成时，不关闭后来打开的分润配置", async () => {
    let finishSave!: (result: Awaited<ReturnType<typeof profitAllocationApi.set>>) => void;
    const saving = new Promise<Awaited<ReturnType<typeof profitAllocationApi.set>>>((resolve) => { finishSave = resolve; });
    vi.mocked(profitAllocationApi.set).mockReturnValueOnce(saving);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("DG-2026-0002", "分润配置");
    const second = await modalOf(/分润 · DG-2026-0002/);
    fireEvent.change(within(second).getAllByLabelText("金额")[0], { target: { value: "200.00" } });
    await act(async () => finishSave(profitAllocationResponse([])));
    expect(second).toBeVisible();
    expect(within(second).getAllByLabelText("金额")[0]).toHaveValue("200.00");
  });

  it("上一单保存失败时不在新订单弹窗显示旧错误", async () => {
    let failSave!: (reason: Error) => void;
    const saving = new Promise<Awaited<ReturnType<typeof profitAllocationApi.set>>>((_resolve, reject) => { failSave = reject; });
    vi.mocked(profitAllocationApi.set).mockReturnValueOnce(saving);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("DG-2026-0002", "分润配置");
    const second = await modalOf(/分润 · DG-2026-0002/);
    await act(async () => failSave(new Error("上一单保存失败")));
    expect(second).toBeVisible();
    expect(within(second).queryByText(/上一单保存失败/)).toBeNull();
  });

  it("分润保存中重复提交只写入一次", async () => {
    let finishSave!: (result: Awaited<ReturnType<typeof profitAllocationApi.set>>) => void;
    const saving = new Promise<Awaited<ReturnType<typeof profitAllocationApi.set>>>((resolve) => { finishSave = resolve; });
    vi.mocked(profitAllocationApi.set).mockReturnValue(saving);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const form = within(modal).getAllByLabelText("金额")[0].closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    fireEvent.submit(form);
    await act(async () => { await Promise.resolve(); });
    expect(profitAllocationApi.set).toHaveBeenCalledTimes(1);
    await act(async () => finishSave(profitAllocationResponse([])));
  });

  it("分润保存锁定当前订单，但不阻塞其他订单", async () => {
    let finish!: (result: Awaited<ReturnType<typeof profitAllocationApi.set>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof profitAllocationApi.set>>>((resolve) => { finish = resolve; });
    vi.mocked(profitAllocationApi.set).mockReturnValueOnce(pending).mockResolvedValueOnce(profitAllocationResponse([]));
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    try {
      expect(within(first).getAllByLabelText("金额")[0]).toBeDisabled();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(first).not.toBeVisible());
      await openRowMenu("HS-2026-0001", "分润配置");
      const reopened = await modalOf(/分润 · HS-2026-0001/);
      expect(within(reopened).getAllByLabelText("金额")[0]).toBeDisabled();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(reopened).not.toBeVisible());
      await openRowMenu("DG-2026-0002", "分润配置");
      const second = await modalOf(/分润 · DG-2026-0002/);
      expect(within(second).getAllByLabelText("金额")[0]).toBeEnabled();
      await clickModalOk(second);
      await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(2));
    } finally {
      await act(async () => { finish(profitAllocationResponse([])); await pending; });
    }
  });

  it("分润：只展示可分配动作，公司比例由规则配置补入", async () => {
    // 空分润 → 只展示入库、售出、运营；公司 40% 隐藏并由规则配置自动补入。
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], { order_profit: "5000.00", allocatable_profit: "3000.00", company_rate: "40.00", action_candidates: { BUY: [11], SELL: [22], OPERATION: [33], COMPANY: [] } }));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1,
      form_extra: {
        business_responsible_ids: [11],
        sell_delivery_responsible_ids: [22],
      },
      events: [
        { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, operator_user_ids: [], cancellable_amount: "1000.00" },
        { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "1500.00", occurred_on: "2026-10-02", is_posted: true, operator_user_ids: [], cancellable_amount: "1500.00" },
        { id: 103, event_no: "EV-103", order_id: 1, event_type: "OPERATE", operation_type: "DESCRIPTION", amount: "100.00", occurred_on: "2026-10-02", is_posted: true, operator_user_ids: [33], cancellable_amount: "100.00" },
      ],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText(/可分配利润/)).toBeInTheDocument();
    expect(within(modal).getByText("3,000.00")).toBeInTheDocument();
    expect(within(modal).getAllByLabelText("比例")).toHaveLength(3);
    for (const label of ["入库", "售出", "运营"]) {
      expect(within(modal).getByText(label)).toBeInTheDocument();
    }
    expect(within(modal).queryByText("公司")).toBeNull();
    // 入库取建单操作人，售出取卖出表单操作人，运营取运营信息中的动作操作人，均自动带出。
    expect(within(modal).getByText("回收员")).toBeInTheDocument();
    expect(within(modal).getByText("售出员")).toBeInTheDocument();
    expect(within(modal).getByText("运营员")).toBeInTheDocument();
  });

  it("最后配置的动作人员取得分润余数，不受页面行顺序影响", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "5000.00", allocatable_profit: "3000.00", company_rate: "40.00",
      action_candidates: { BUY: [11], SELL: [22], OPERATION: [33], COMPANY: [] },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const rates = within(modal).getAllByLabelText("比例");
    fireEvent.change(rates[2], { target: { value: "5" } });
    fireEvent.change(rates[0], { target: { value: "10" } });
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    expect(vi.mocked(profitAllocationApi.set).mock.calls[0][6]).toEqual({ allocation_type: "BUY", user_id: 11 });
  });

  it("分润：一个动作多人时提交动作合计，均分由后端处理", async () => {
    // 前端只提交动作合计和人员名单；按人数均分由后端保存服务统一处理。
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], { order_profit: "5000.00", action_candidates: { BUY: [11, 22], SELL: [22], OPERATION: [33], COMPANY: [] } }));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1,
      form_extra: {
        business_responsible_ids: [11, 22],
        sell_delivery_responsible_ids: [22],
        operation_responsible_ids: [33],
      },
      events: [
        { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, operator_user_ids: [], cancellable_amount: "1000.00" },
        { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "1500.00", occurred_on: "2026-10-02", is_posted: true, operator_user_ids: [], cancellable_amount: "1500.00" },
      ],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);

    // 入库两人只占一行，人员多选后填写动作合计；比例随金额即时换算。
    expect(within(modal).getByText("入库")).toBeInTheDocument();
    expect(within(modal).getAllByLabelText("比例")).toHaveLength(3);
    const amounts = within(modal).getAllByLabelText("金额");
    fireEvent.change(amounts[0], { target: { value: "300.00" } });

    // 售出 150.00、运营留空；公司金额由后端按固定比例自动补入。
    fireEvent.change(amounts[1], { target: { value: "150.00" } });

    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    const [, payload, extra, amountsChanged] = vi.mocked(profitAllocationApi.set).mock.calls[0];
    expect(extra).toBeUndefined();
    expect(amountsChanged).toBe(true);
    const buyRows = payload.filter((item) => item.allocation_type === "BUY");
    expect(buyRows).toEqual([{ allocation_type: "BUY", employee_ids: [11, 22], role: "BUYER", allocation_rate: "6.00", allocation_amount: "300.00" }]);
    expect(payload).toHaveLength(4);
  });

  it("分润保存成功后不等待台账刷新即可关闭弹窗", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse(actionAllocationRows, { order_profit: "5000.00", allocatable_profit: "3000.00", company_rate: "40.00" }));
    await openLedger();
    await ui.click(screen.getByRole("combobox", { name: "分润状态筛选" }));
    await ui.click(screen.getByRole("option", { name: "未分润" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ allocation_status: "pending" })));
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    let finish!: (value: never) => void;
    const slowReload = new Promise<never>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(slowReload);
    vi.mocked(ordersApi.ledgerSummary).mockClear();
    vi.mocked(ordersApi.ledgerSummary).mockResolvedValueOnce(orderLedgerSummary({ total_count: 0 }));
    await ui.click(within(modal).getByRole("button", { name: "编辑" }));
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /分润 · HS-2026-0001/ })).toBeNull());
    await act(async () => { finish(pageResponse([]) as never); await slowReload; });
    await waitFor(() => expect(screen.queryByText(order1.order_no)).not.toBeInTheDocument());
    expect(ordersApi.ledgerSummary).toHaveBeenCalledWith(expect.objectContaining({ allocation_status: "pending" }));
  });

  it("分润：提交表单数据并由后端决定保存口径", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
      ...allFormFields().filter((field) => field.order_type_code === scope),
      ...(scope === "ALLOCATION" ? [{ id: 9001, order_type_code: scope, field_key: "receipt", label: "分润凭据",
        field_type: "TEXT", required: true, is_active: true, sort_order: 99, locked: false, is_custom: true,
        section: "FINANCE" }, { id: 9002, order_type_code: scope, field_key: "optional_number", label: "分润附加数字",
        field_type: "NUMBER", required: false, is_active: true, sort_order: 100, locked: false, is_custom: true,
        section: "BUSINESS" }] : []),
    ] as never);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse(actionAllocationRows, { order_profit: "5000.00", allocatable_profit: "3000.00", company_rate: "40.00" }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getAllByLabelText("比例")).toHaveLength(3);
    await ui.click(within(modal).getByRole("button", { name: "编辑" }));
    await ui.type(await within(modal).findByLabelText("分润凭据"), "分润凭据A");
    await ui.type(within(modal).getByLabelText("分润附加数字"), "17");
    await ui.clear(within(modal).getByLabelText("分润附加数字"));
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    const [, payload] = vi.mocked(profitAllocationApi.set).mock.calls[0];
    expect(payload).toHaveLength(4);
    expect(payload.map((item) => item.allocation_type)).toEqual(["BUY", "SELL", "OPERATION", "COMPANY"]);
    expect(payload.find((item) => item.allocation_type === "OPERATION")).toMatchObject({ employee_ids: [9], role: "SERVICE" });
    // 同时提交展示的比例与金额，由后端依据利润及修改状态决定保存口径。
    expect(payload.find((item) => item.allocation_type === "COMPANY")).toMatchObject({ allocation_rate: "40.00", allocation_amount: null });
    expect(vi.mocked(profitAllocationApi.set).mock.calls[0][3]).toBe(false);
    expect(vi.mocked(profitAllocationApi.set).mock.calls[0][2]).toEqual(expect.objectContaining({ receipt: "分润凭据A" }));
    expect(vi.mocked(profitAllocationApi.set).mock.calls[0][2]).not.toHaveProperty("optional_number");
  });

});
