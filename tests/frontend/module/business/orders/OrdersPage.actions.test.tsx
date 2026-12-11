import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { OrdersPage } from "@/business/OrdersPage";
import { H5OrdersList } from "@h5/business/orders/ledger/H5OrdersList";
import { defaultOperatorUserIds } from "@/business/shared/order_detail/editing/editor-utils";
import { CashflowModal } from "@/finance/cashflow/CashflowModal";
import { createOrderCashflow } from "@/finance/cashflow/cashflow-service";
import { useOrderCancellation } from "@/business/orders/actions/useOrderCancellation";
import { createLatestRequest } from "@/shared/hooks/useLatestRequest";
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

it("详情新增动作行默认当前员工", () => {
  const employees = [
    { id: 3, username: "operator", display_name: "业务员", is_active: true },
    { id: 5, username: "xiaoxuan", display_name: "小轩", is_active: true },
  ];
  expect(defaultOperatorUserIds(employees, "xiaoxuan")).toEqual([5]);
  expect(defaultOperatorUserIds(employees, "missing")).toBeUndefined();
});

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
  it("手机订单列表中的买家和卖家分别进入客户详情，不触发订单详情", async () => {
    const onOpen = vi.fn();
    renderLight(<MemoryRouter initialEntries={["/business/ledger"]}><H5OrdersList
      rows={[{ ...order1, customers: [{ id: 11, name: "卖家甲", role: "SELLER" }, { id: 12, name: "买家乙", role: "BUYER" }], counterparties: [{ id: 13, name: "同行丙", role: "PEER" }] }]}
      columns={[{ dataIndex: "order_no" }, { key: "customers" }]} loading={false} error={false} page={1} pageSize={10} total={1}
      onPageChange={() => {}} onOpen={onOpen} /> </MemoryRouter>, { user: "admin" });
    const seller = await screen.findByRole("link", { name: "卖家甲" });
    expect(seller).toHaveAttribute("href", "/customers/profiles/11");
    expect(screen.getByRole("link", { name: "买家乙" })).toHaveAttribute("href", "/customers/profiles/12");
    expect(screen.getByRole("link", { name: "同行丙" })).toHaveAttribute("href", "/customers/counterparties/13");
    fireEvent.click(seller);
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("手机订单列表不显示客户待关联提示", async () => {
    renderLight(<H5OrdersList rows={[{ ...order1, customers: [] }]} columns={[{ dataIndex: "order_no" }, { key: "customers" }]}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={() => {}} />);
    expect(await screen.findByRole("button", { name: /HS-2026-0001/ })).not.toHaveTextContent("客户待关联");
  });

  it("手机提号订单提示缺失的供货方", async () => {
    renderLight(<H5OrdersList rows={[{ ...order1, order_type: "TH", supplier_linked: false }]} columns={[{ dataIndex: "order_no" }, { key: "customers" }]}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={() => {}} />);
    expect(await screen.findByRole("button", { name: /HS-2026-0001/ })).toHaveTextContent("供货方待关联");
  });

  it.each(["BUY", "SELL"] as const)("取消 %s 等待操作人期间关闭弹窗不会写入旧订单", async (eventType) => {
    let finish!: (value: Awaited<ReturnType<typeof client.currentUser>>) => void;
    vi.mocked(client.currentUser).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 31, username: "first", display_name: "员工甲", is_active: true },
      { id: 32, username: "second", display_name: "员工乙", is_active: true },
    ]);
    const order = { ...order1, status: eventType === "BUY" ? "ACTIVE" : "COMPLETED", events: [
      { id: 101, event_no: "EV-101", order_id: 1, event_type: eventType, amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" },
    ] } as Order;
    const request = createLatestRequest();
    const { result } = renderHook(() => useOrderCancellation({ selectedOrder: order, setSelectedOrder: vi.fn(), load: vi.fn(), refreshCachedLedgerDetail: vi.fn(), actionRequest: request }));
    renderLight(<Form form={result.current.cancelForm} />);
    await act(async () => result.current.openCancelTransaction());
    let submission!: Promise<void>;
    act(() => { submission = result.current.submitCancelTransaction({ cancelled_on: "2026-10-15", reason: "取消", amount: "100.00", cancel_amount: "100.00", pool_id: 7 }); });
    await waitFor(() => expect(client.currentUser).toHaveBeenCalled());
    act(() => result.current.closeCancelTransaction());
    await act(async () => { finish({ id: 31, username: "first" } as never); await submission; });
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });
  it("手机订单列表显示实时合约状态，保留尚未手工标记的逾期", async () => {
    renderLight(<H5OrdersList
      rows={[{ ...order3, status: "INSTALLMENT", installment_status: "PENDING", installment_display_status: "OVERDUE" }]}
      columns={[{ dataIndex: "order_no" }, { dataIndex: "sale_amount" }]} loading={false} error={false} page={1} pageSize={10} total={1}
      onPageChange={() => {}} onOpen={() => {}}
    />);
    const row = await screen.findByRole("button", { name: /HS-2026-0003/ });
    expect(row).toHaveTextContent("逾期");
    expect(row).not.toHaveTextContent("合约状态");
    expect(screen.getByLabelText("合约状态：逾期")).toBeVisible();
    expect(row).toHaveTextContent("售出金额 ¥12,000.00");
    expect(row).toHaveTextContent("分期已收 ¥3,000.00");
  });
  it.each(["ACTIVE", "SETTLED", "CLOSED"] as const)("手机分期订单号与售出金额同行，不显示 %s 状态文字", async (status) => {
    renderLight(<H5OrdersList
      rows={[{ ...order3, status: "INSTALLMENT", installment_display_status: status }]}
      columns={[{ dataIndex: "order_no" }, { dataIndex: "sale_amount" }]} loading={false} error={false} page={1} pageSize={10} total={1}
      onPageChange={() => {}} onOpen={() => {}} />);
    const row = await screen.findByRole("button", { name: /售出金额/ });
    const group = row.querySelector(".orders-h5-row__group:has(span)");
    expect(group).toHaveTextContent(`${order3.order_no}售出金额`);
    expect(row).not.toHaveTextContent("还款中");
    expect(row).not.toHaveTextContent("已结清");
    expect(row).not.toHaveTextContent("已关闭");
    expect(row).toHaveTextContent("分期已收 ¥3,000.00");
  });
  it("手机订单列表只显示已核算的代挂售出和系统下架利润", async () => {
    const rows: Order[] = [
      { ...order2, id: 31, order_no: "DG-0031", status: "CANCELLED", account_status: "VOID", profit_base: "80.00", consignment_profit_recognition_date: "2026-12-03" },
      { ...order2, id: 32, order_no: "DG-0032", status: "CANCELLED", account_status: "WAITING", profit_base: "30.00", consignment_profit_recognition_date: null },
      { ...order2, id: 33, order_no: "DG-0033", status: "COMPLETED", account_status: "SOLD", profit_base: "60.00", consignment_profit_recognition_date: null },
      { ...order2, id: 34, order_no: "DG-0034", status: "COMPLETED", account_status: "SOLD", profit_base: "50.00", consignment_profit_recognition_date: "2026-12-01" },
    ];
    renderLight(<H5OrdersList rows={rows} columns={[{ dataIndex: "order_no" }, { dataIndex: "profit_base" }]}
      loading={false} error={false} page={1} pageSize={10} total={4} onPageChange={() => {}} onOpen={() => {}} />);
    expect(await screen.findByRole("button", { name: /DG-0031/ })).toHaveTextContent("利润 ¥80.00");
    expect(screen.getByRole("button", { name: /DG-0032/ })).not.toHaveTextContent("¥30.00");
    expect(screen.getByRole("button", { name: /DG-0033/ })).not.toHaveTextContent("¥60.00");
    expect(screen.getByRole("button", { name: /DG-0034/ })).toHaveTextContent("利润 ¥50.00");
  });
  it("在手时间使用服务端结果，缺失时不从日期重新推算", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { ...order1, inventory_entry_at: "2026-10-01T09:30:00", sale_at: "2026-10-17T16:45:00", in_hand_time: null },
      { ...order1, id: 42, order_no: "HS-2026-0042", in_hand_time: "服务端时长" },
    ]));
    await openLedger();
    expect(within(tableRow("HS-2026-0001")).queryByText("16天7小时15分")).not.toBeInTheDocument();
    expect(within(tableRow("HS-2026-0042")).getByText("服务端时长")).toBeInTheDocument();
  });
  it("订单台账保留凭证，管理员也不显示物理删除入口", async () => {
    await openLedger();
    expect(within(tableRow("HS-2026-0001")).queryByRole("button", { name: "删除" })).toBeNull();
  });
  it("分期订单展示售出金额而不是买入金额合计", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    await openLedger();
    expect(screen.getAllByText("¥12,000.00").length).toBeGreaterThan(0);
  });

  it("类型筛选：切换 Segmented 后仅保留该类型订单", async () => {
    vi.mocked(ordersApi.listPage).mockImplementation(async (params) => pageResponse(params?.order_type === "HS" ? [order1] : orders));
    await openLedger();
    fireEvent.click(screen.getByRole("radio", { name: /回收/ }));
    await waitFor(() => expect(screen.queryByText("DG-2026-0002")).toBeNull());
    expect(screen.getAllByText("HS-2026-0001").length).toBeGreaterThan(0);
  });

  it("业务模式筛选：切换到分销后过滤自营订单", async () => {
    vi.mocked(ordersApi.listPage).mockImplementation(async (params) => pageResponse(params?.business_mode === "DISTRIBUTION" ? [order2] : orders));
    await openLedger();
    fireEvent.click(screen.getByRole("radio", { name: "分销" }));
    await waitFor(() => expect(screen.queryByText("HS-2026-0001")).toBeNull());
    expect(screen.getAllByText("DG-2026-0002").length).toBeGreaterThan(0);
  });

  it("切换 Tab 到分期与回款/库存中心", async () => {
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "分期与回款" })).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(screen.getByRole("tab", { name: "库存中心" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "库存中心" })).toHaveAttribute("aria-selected", "true"));
  });

  // 逾期标记是全局动作（后端按 as_of 扫描全部合约），入口从分期面板收敛到
  // 订单页「分期与回款」Tab 的右上角，这两个用例随功能入口一起从 InstallmentsPanel.flows 迁入。
  it("切走再切回「分期与回款」会重拉分期列表（切入即刷新）", async () => {
    installmentListFixture.mockResolvedValue([]);
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    // 首次切入只靠挂载 load，不自增 refreshKey（避免双请求）
    expect(installmentListFixture).toHaveBeenCalledTimes(1);
    const callsAfterFirstEntry = installmentListFixture.mock.calls.length;

    fireEvent.click(screen.getByRole("tab", { name: "订单台账" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "订单台账" })).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));

    await waitFor(() =>
      expect(installmentListFixture.mock.calls.length).toBeGreaterThan(callsAfterFirstEntry),
    );
  });

  it("手机分期与回款不显示手工标记逾期入口", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    installmentListFixture.mockResolvedValue([]);
    renderLight(<MemoryRouter initialEntries={["/business/collections"]}><OrdersPage initialTab="collections" /></MemoryRouter>, { user: "admin" });
    await screen.findByRole("tab", { name: "分期与回款" });
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "标记逾期" })).toBeNull();
  });

  it("标记逾期失败时提示错误且允许重试", async () => {
    installmentListFixture.mockResolvedValue([]);
    vi.mocked(installmentsApi.markOverdue).mockRejectedValueOnce(new Error("逾期标记失败"));
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    const button = await screen.findByRole("button", { name: /标记逾期/ });
    await ui.click(button);
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("逾期标记失败")));
    expect(button).not.toHaveClass("ant-btn-loading");
    vi.mocked(installmentsApi.markOverdue).mockResolvedValueOnce({ marked: 1 });
    await ui.click(button);
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("已标记 1 笔逾期"));
  });

  // 原两条（有新增 / 无新增）是同一条「标记逾期」路径的两个分支，合并为一次挂载逐次点击。
  it("标记逾期：有新增提示笔数并刷新列表，无新增提示当前无新增", async () => {
    installmentListFixture.mockResolvedValue([]);
    vi.mocked(installmentsApi.markOverdue).mockResolvedValue({ marked: 3 });
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    const callsBefore = installmentListFixture.mock.calls.length;

    await ui.click(screen.getByRole("button", { name: /标记逾期/ }));

    await waitFor(() => expect(installmentsApi.markOverdue).toHaveBeenCalled());
    expect(message.success).toHaveBeenCalledWith("已标记 3 笔逾期");
    // installmentRefreshKey 自增 → 分期面板重新 load
    await waitFor(() => expect(screen.getByRole("tab", { name: "分期与回款" })).toBeInTheDocument());
    expect(installmentListFixture.mock.calls.length).toBeGreaterThan(callsBefore);

    // 分支二：本次标记 0 笔
    vi.mocked(installmentsApi.markOverdue).mockResolvedValue({ marked: 0 });
    await ui.click(screen.getByRole("button", { name: /标记逾期/ }));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("当前无新增逾期合约"));
  });

  it("编辑有登记事件订单：统一编辑入口仍可打开库存详情", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      {
        ...order1,
        events: [{ id: 1, event_no: "EV-1", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, cancellable_amount: "1000.00" }],
      },
    ]));
    await openLedger();
    await ui.click(within(tableRow("HS-2026-0001")).getByRole("button", { name: "编辑" }));
    expect(await screen.findByRole("button", { name: "保存修改" })).toBeInTheDocument();
    expect(screen.queryByLabelText("编辑游戏账号/产品")).toBeNull();
  });

  it.each(["分润配置", "资金收支"])("打开%s时订单与辅助数据并行加载", async (action) => {
    await openLedger();
    let finish!: (order: Order) => void;
    const pending = new Promise<Order>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.get).mockReturnValueOnce(pending);
    vi.mocked(employeesApi.list).mockClear();
    vi.mocked(profitAllocationApi.allocations).mockClear();
    vi.mocked(poolsApi.list).mockClear();
    await openRowMenu("HS-2026-0001", action);
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalled());
    if (action === "分润配置") expect(profitAllocationApi.allocations).toHaveBeenCalledWith(1);
    else expect(poolsApi.list).toHaveBeenCalled();
    await act(async () => finish(order1));
    const modal = await modalOf(action === "分润配置" ? /分润 · HS-2026-0001/ : /资金收支 · HS-2026-0001/);
    expect(modal).toBeVisible();
    if (action === "分润配置") {
      await ui.click(within(modal).getByRole("button", { name: "查看订单详情" }));
      await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true, imagePreviews: true }));
      expect(await screen.findByText("订单详情")).toBeInTheDocument();
    }
  });

  // 原两条（按姓名预填 / 展示订单总利润）同一份夹具、同一入口、纯只读，合并为一次挂载。
  it.each(["切换", "关闭"])("订单资金收支%s后，较早的请求不能打开其他订单", async (action) => {
    let finishFirst!: (order: Order) => void;
    const first = new Promise<Order>((resolve) => { finishFirst = resolve; });
    vi.mocked(ordersApi.get).mockImplementation((id) => id === 1 ? first : Promise.resolve(order2));
    vi.mocked(orderCashflowsApi.create).mockResolvedValue({} as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    await openRowMenu("DG-2026-0002", "资金收支");
    const second = await modalOf(/资金收支 · DG-2026-0002/);
    fireEvent.change(within(second).getByLabelText("金额"), { target: { value: "200" } });
    fireEvent.change(within(second).getByLabelText("收支备注"), { target: { value: "第二单" } });
    if (action === "关闭") {
      fireEvent.click(second.querySelector(".ant-modal-close") as HTMLElement);
      await waitFor(() => expect(second).not.toBeVisible());
    }
    await act(async () => finishFirst(order1));
    expect(screen.queryByRole("dialog", { name: /资金收支 · HS-2026-0001/ })).toBeNull();
    if (action === "关闭") {
      expect(screen.queryByRole("dialog", { name: /资金收支 · DG-2026-0002/ })).toBeNull();
    } else {
      expect(second).toBeVisible();
      expect(within(second).getByLabelText("金额")).toHaveValue("200");
      await clickModalOk(second);
      await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledWith(2, expect.objectContaining({ amount: "200", note: "第二单" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    }
  });


  it.each(["成功", "失败"])("上一单资金收支提交%s后，不影响后来打开的订单", async (result) => {
    let finish!: (value: Awaited<ReturnType<typeof orderCashflowsApi.create>>) => void;
    let fail!: (error: Error) => void;
    vi.mocked(orderCashflowsApi.create).mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? order1 : order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const first = await modalOf(/资金收支 · HS-2026-0001/);
    fireEvent.change(within(first).getByLabelText("金额"), { target: { value: "100" } });
    fireEvent.change(within(first).getByLabelText("收支备注"), { target: { value: "第一单" } });
    await clickModalOk(first);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("DG-2026-0002", "资金收支");
    let second = await modalOf(/资金收支 · DG-2026-0002/);
    expect(second.querySelector(".ant-modal-footer .ant-btn-primary")).not.toHaveClass("ant-btn-loading");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(second).not.toBeVisible());
    await openRowMenu("HS-2026-0001", "资金收支");
    const firstAgain = await modalOf(/资金收支 · HS-2026-0001/);
    expect(firstAgain.querySelector(".ant-modal-footer .ant-btn-primary")).toHaveClass("ant-btn-loading");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(firstAgain).not.toBeVisible());
    await openRowMenu("DG-2026-0002", "资金收支");
    second = await modalOf(/资金收支 · DG-2026-0002/);
    fireEvent.change(within(second).getByLabelText("金额"), { target: { value: "200" } });
    await act(async () => { if (result === "成功") finish({} as never); else fail(new Error("第一单提交失败")); });
    expect(second).toBeVisible();
    expect(within(second).getByLabelText("金额")).toHaveValue("200");
    expect(within(second).queryByText(/第一单提交失败/)).toBeNull();
  });



  it("资金账户列表刷新时保留已填写的收支草稿", async () => {
    const target = { orderId: 1, orderNo: "HS-2026-0001" };
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
    const view = renderLight(<CashflowModal target={target} pools={[]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    await ui.type(within(modal).getByLabelText("金额"), "500");
    await ui.type(within(modal).getByLabelText("收支备注"), "客户取消");
    view.rerender(<CashflowModal target={target} pools={pools} onClose={() => undefined} onCreated={() => undefined} />);
    expect(within(modal).getByLabelText("金额")).toHaveValue("500");
    expect(within(modal).getByLabelText("收支备注")).toHaveValue("客户取消");
    expect(within(modal).getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("投资款荷包");
  });


  it.each([undefined, "INVALID"])("资金收支方向为 %s 时拒绝写入", async (direction) => {
    await expect(createOrderCashflow(1, { direction: direction as "IN" | "OUT" | undefined, amount: "100", pool_id: 7, note: "测试" }, "draft-key", "2026-11-30")).rejects.toThrow("请选择有效的资金流向");
    expect(orderCashflowsApi.create).not.toHaveBeenCalled();
  });




  it("较早的售出请求不能打断后来打开的其他订单操作", async () => {
    let finish!: (detail: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const slowDetail = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(slowDetail);
    vi.mocked(ordersApi.get).mockResolvedValue(order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "售出");
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1));
    await openRowMenu("DG-2026-0002", "资金收支");
    const modal = await modalOf(/资金收支 · DG-2026-0002/);
    fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "200" } });
    await act(async () => finish({ account: { id: 5, source_order_id: 1, inventory_type: "RECOVERY" }, orders: [] } as never));
    expect(modal).toBeVisible();
    expect(within(modal).getByLabelText("金额")).toHaveValue("200");
    expect(screen.queryByText("售出回收账号")).toBeNull();
  });

  it("售出详情返回其他账号时不打开售出弹窗", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 999, inventory_type: "RECOVERY" }, orders: [],
    } as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "售出");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("账号详情与当前订单不一致，请刷新后重试"));
    expect(screen.queryByText("售出回收账号")).toBeNull();
  });

  it("较早的编辑请求不能在后来打开资金收支后展开旧订单", async () => {
    let finish!: (detail: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const slowDetail = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(slowDetail);
    vi.mocked(ordersApi.get).mockResolvedValue(order2);
    await openLedger();
    await openRowMenu("HS-2026-0001", "编辑");
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true }));
    await openRowMenu("DG-2026-0002", "资金收支");
    const modal = await modalOf(/资金收支 · DG-2026-0002/);
    await act(async () => finish({
      account: { id: 5, source_order_id: 1, inventory_type: "RECOVERY", status: "WAITING" },
      orders: [{ active_consignments: [], order_id: 1, order_no: order1.order_no, order_type: "HS", events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
    } as never));
    expect(modal).toBeVisible();
    expect(screen.queryByText("保存修改")).toBeNull();
  });




  it("订单台账不提供交付操作入口", async () => {
    await openLedger();
    expect(within(tableRow("HS-2026-0001")).queryByRole("button", { name: "交付" })).toBeNull();
  });

  it("运营：订单台账提供描述快捷入口并登记 DESCRIPTION 业务事件", async () => {
    await openLedger();
    await ui.click(within(tableRow("HS-2026-0001")).getByRole("button", { name: "运营" }));
    await ui.click(screen.getByRole("menuitem", { name: "描述" }));
    const descriptionInput = await screen.findByPlaceholderText("补充账号等级、资源、限制等信息");
    const modal = descriptionInput.closest(".ant-modal-content") as HTMLElement;
    await ui.type(descriptionInput, "台账补充描述");
    await ui.click(within(modal).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        profile: { account_description: "台账补充描述" },
        new_events: [expect.not.objectContaining({ note: expect.any(String) })],
      }),
    ));
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("取消：存在买入流水时按实际金额取消入库", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1,
      events: [{ id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, cancellable_amount: "1000.00" }],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toBeInTheDocument();
    await ui.type(screen.getByLabelText("取消原因"), "重复登记");
    await clickModalOk(modal);
    await waitFor(() =>
      expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ offset_event_id: 101, amount: "1000.00" }),
       expect.stringMatching(/^[0-9a-f]{32}$/))
    );
  });

  it("重开买入业务日期较早时仍按售出前取消处理", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [
      { id: 103, event_no: "EV-103", order_id: 1, event_type: "BUY", amount: "80.00", occurred_on: "2026-01-02", pool_id: 7, is_posted: true, cancellable_amount: "80.00" },
      { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" },
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "200.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("80.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消重开入库");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1,
      expect.objectContaining({ offset_event_id: 103, amount: "80.00", pool_id: 7 }), expect.any(String)));
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("部分退款回库后再次取消按库存买入退款处理", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "ACTIVE", events: [
      { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" },
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "150.00" },
      { id: 103, event_no: "EV-103", order_id: 1, event_type: "CANCEL", amount: "50.00", occurred_on: "2026-10-03", pool_id: 7, is_posted: true, cancellable_amount: "0.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("100.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消回库库存");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1,
      expect.objectContaining({ offset_event_id: 101, amount: "100.00", pool_id: 7 }), expect.any(String)));
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("退款回库后没有可退买入时允许零退款取消库存", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "ACTIVE", events: [
      { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "0.00" },
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "150.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消回库库存");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1,
      expect.objectContaining({ amount: "0.00" }), expect.any(String)));
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("再售业务日期较早时仍按最后售出流水退款", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 104, event_no: "EV-104", order_id: 1, event_type: "SELL", amount: "300.00", occurred_on: "2026-01-03", pool_id: 7, is_posted: true, cancellable_amount: "300.00" },
      { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" },
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "200.00" },
      { id: 103, event_no: "EV-103", order_id: 1, event_type: "BUY", amount: "80.00", occurred_on: "2026-10-03", pool_id: 7, is_posted: true, cancellable_amount: "80.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退款金额")).toHaveValue("300.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "客户退款");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(1,
      expect.objectContaining({ event_type: "CANCEL", offset_event_id: 104, amount: "300.00" }), expect.any(String)));
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
  });

  it("售出后取消允许零退款并保留售款", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "200.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    await ui.clear(within(modal).getByLabelText("退款金额"));
    await ui.type(within(modal).getByLabelText("退款金额"), "0");
    await ui.type(within(modal).getByLabelText("取消原因"), "客户不退款");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(1,
      expect.objectContaining({ event_type: "CANCEL", offset_event_id: 102, amount: "0", finalize_sale_cancel: true }), expect.any(String)));
  });

  it("FE-252：取消依赖的资金账户加载完成后才允许确认", async () => {
    const cancelOrder = {
      ...order1,
      id: 21,
      order_no: "HS-CANCEL-ASYNC-01",
      trade_date: "2026-11-01",
    };
    let resolvePools!: (value: unknown[]) => void;
    const poolsPending = new Promise<unknown[]>((resolve) => {
      resolvePools = resolve;
    });

    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([cancelOrder]));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...cancelOrder,
      events: [{ id: 2101, order_id: 21, event_type: "BUY", event_no: "EV-CANCEL-ASYNC-01", amount: "100.00", occurred_on: "2026-11-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" }],
    });
    vi.mocked(poolsApi.list).mockImplementation(() => poolsPending as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);

    await openLedger();
    await openRowMenu("HS-CANCEL-ASYNC-01", "取消");
    expect(screen.queryByText(/取消 · HS-CANCEL-ASYNC-01/)).not.toBeInTheDocument();

    resolvePools([{ id: 7, code: "HJ_INVEST", name: "投资款荷包", status: "ACTIVE" }]);
    const modal = await modalOf(/取消 · HS-CANCEL-ASYNC-01/);
    await ui.type(within(modal).getByLabelText("取消原因"), "异步加载回归");
    await clickModalOk(modal);

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ offset_event_id: 2101, pool_id: 7 }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("连续取消不同订单时，旧请求不能覆盖当前订单及退款金额", async () => {
    let finishFirst!: (pools: Pool[]) => void;
    const firstPools = new Promise<Pool[]>((resolve) => { finishFirst = resolve; });
    const secondOrder = { ...order1, id: 2, order_no: "HS-2026-0002", account_id: 6 };
    const detail = (order: Order, amount: string, eventId: number) => ({ ...order, events: [
      { id: eventId, event_no: `EV-${eventId}`, order_id: order.id, event_type: "BUY", amount, occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: amount },
    ] }) as Order;
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order1, secondOrder]));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => id === 1 ? detail(order1, "100.00", 101) : detail(secondOrder, "250.00", 202));
    await openLedger();
    const pools = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }] as Pool[];
    vi.mocked(poolsApi.list).mockReturnValueOnce(firstPools).mockResolvedValue(pools);
    await openRowMenu("HS-2026-0001", "取消");
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalled());
    await openRowMenu("HS-2026-0002", "取消");
    const modal = await modalOf(/取消 · HS-2026-0002/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("250.00");
    fireEvent.change(within(modal).getByLabelText("取消原因"), { target: { value: "第二单" } });
    await act(async () => finishFirst(pools));
    expect(modal).toBeVisible();
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("250.00");
    expect(within(modal).getByLabelText("取消原因")).toHaveValue("第二单");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(2, expect.objectContaining({ amount: "250.00", offset_event_id: 202, reason: "第二单" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("取消交易提交中重复确认只发送一次", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.inventoryOffsale>>) => void;
    vi.mocked(ordersApi.inventoryOffsale).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [] });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    fireEvent.change(within(modal).getByLabelText("取消原因"), { target: { value: "取消交易" } });
    const form = within(modal).getByLabelText("取消原因").closest("form")!;
    await act(async () => { fireEvent.submit(form); });
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    expect(within(modal).getByLabelText("取消原因")).toBeDisabled();
    await act(async () => { fireEvent.submit(form); });
    expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true }));
    await waitFor(() => expect(modal).not.toBeVisible());
  });

  it("上一笔取消成功后不关闭新订单的取消弹窗", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.inventoryOffsale>>) => void;
    vi.mocked(ordersApi.inventoryOffsale).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const secondOrder = { ...order1, id: 2, order_no: "HS-2026-0002", account_id: 6 };
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order1, secondOrder]));
    vi.mocked(ordersApi.get).mockImplementation(async (id) => ({ ...(id === 1 ? order1 : secondOrder), events: [] }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const first = await modalOf(/取消 · HS-2026-0001/);
    fireEvent.change(within(first).getByLabelText("取消原因"), { target: { value: "第一单" } });
    await clickModalOk(first);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(first).not.toBeVisible());
    await openRowMenu("HS-2026-0002", "取消");
    const second = await modalOf(/取消 · HS-2026-0002/);
    fireEvent.change(within(second).getByLabelText("取消原因"), { target: { value: "第二单" } });
    await act(async () => finish({ ok: true }));
    expect(second).toBeVisible();
    expect(within(second).getByLabelText("取消原因")).toHaveValue("第二单");
  });

  it("取消已提交后不等待台账刷新即可关闭弹窗", async () => {
    let finishReload!: (value: Awaited<ReturnType<typeof ordersApi.listPage>>) => void;
    const reload = new Promise<Awaited<ReturnType<typeof ordersApi.listPage>>>((resolve) => { finishReload = resolve; });
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [] });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    fireEvent.change(within(modal).getByLabelText("取消原因"), { target: { value: "取消交易" } });
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(reload);
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(modal).not.toBeVisible());
    await act(async () => finishReload(pageResponse(orders)));
  });

  it("取消：冲销入库流水并进入公司钱包", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1,
      events: [{ id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "1000.00" }],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toBeInTheDocument();
    expect(within(modal).getByLabelText("收款账户")).toBeInTheDocument();
    await ui.click(within(modal).getByLabelText("收款账户"));
    await ui.click((await screen.findAllByText("投资款荷包"))[1]);
    await ui.type(within(modal).getByLabelText("取消原因"), "对方退款");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ pool_id: 7, operator_user_ids: expect.arrayContaining([expect.any(Number)]) }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("未售出订单无买入流水时可零退款取消", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [] });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1, expect.objectContaining({ amount: "0.00", reason: "取消交易" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("订单入口取消入库展示所有板块字段并过滤空值", async () => {
    const fields = [...allFormFields(),
      { id: 901, order_type_code: "INVREFUND", field_key: "receipt", label: "取消凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: "INVREFUND", field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ];
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => fields.filter((field) => field.order_type_code === scope));
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [] });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1,
      expect.objectContaining({ amount: "0.00", form_extra: { receipt: "凭据A" } }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("售出后退款选错原账户时提示并阻止提交", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 7, code: "A", name: "原收款账户", pool_type: "OPERATING", status: "ACTIVE" },
      { id: 8, code: "B", name: "其他账户", pool_type: "OPERATING", status: "ACTIVE" },
    ]);
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "500.00" },
    ] });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    await ui.click(within(modal).getByLabelText("付款账户"));
    await ui.click(await screen.findByText("其他账户", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "退款回库");
    await clickModalOk(modal);
    expect(await within(modal).findByText("退款必须使用原交易的资金账户")).toBeVisible();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("取消售出跨日重试沿用同一日期与幂等键", async () => {
    let date = "2026-11-30";
    const todaySpy = vi.spyOn(format, "today").mockImplementation(() => date);
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "500.00" },
    ] });
    vi.mocked(ordersApi.postEvent).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({ event: { amount: "500.00" } } as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    await ui.type(within(modal).getByLabelText("取消原因"), "取消售出");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    expect(await within(modal).findByText("网络超时")).toBeVisible();
    date = "2026-12-01";
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(ordersApi.postEvent).mock.calls;
    expect(retry[1].occurred_on).toBe(first[1].occurred_on);
    expect(retry[2]).toBe(first[2]);
    todaySpy.mockRestore();
  });

  it("取消：按售出流水做部分退款冲销", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1,
      status: "COMPLETED",
      events: [
        { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, cancellable_amount: "1000.00" },
        { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", is_posted: true, cancellable_amount: "500.00" },
      ],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退款金额")).toBeInTheDocument();
    expect(within(modal).getByLabelText("付款账户")).toBeInTheDocument();
    expect(within(modal).queryByLabelText("售出流水")).toBeNull();
    // 售出取消复用统一冲销弹窗，来源 SELL 流水已由页面内部选定。
    expect(within(modal).getByText(/可退客户金额 ¥500.00/)).toBeInTheDocument();
    // 部分退款：300 < 售出流水剩余 500。
    await ui.clear(within(modal).getByLabelText("退款金额"));
    await ui.type(within(modal).getByLabelText("退款金额"), "300");
    await ui.type(screen.getByLabelText("取消原因"), "部分冲销");
    await clickModalOk(modal);
    await waitFor(() =>
      expect(ordersApi.postEvent).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ event_type: "CANCEL", finalize_sale_cancel: true, offset_event_id: 102, amount: "300" }),
        expect.stringMatching(/^[0-9a-f]{32}$/),
      )
    );
  });







  it("取消：打开详情失败时提示错误", async () => {
    vi.mocked(ordersApi.get).mockRejectedValue(new Error("detail fail"));
    await openLedger();
    await openRowMenu("HS-2026-0001", "取消");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("detail fail")));
  });

  // 原三条（弹窗开关 / P2-190 菜单收起 / 成功后刷新列表）同一入口同一夹具，合并为一次挂载。
  it("新建订单：菜单收起、弹窗开关与成功后刷新列表", async () => {
    await openLedger();
    const before = vi.mocked(ordersApi.listPage).mock.calls.length;
    const trigger = screen.getByRole("button", { name: /新建订单/ });

    await ui.click(trigger);
    expect(await screen.findByText("新建提号订单")).toBeInTheDocument();
    fireEvent.click(await screen.findByText("新建回收订单"));
    expect(await screen.findByTestId("create-stub")).toBeInTheDocument();
    // P2-190：受控下拉，选中后弹层真正卸载，不会浮在弹窗上方
    await waitFor(() => expect(screen.queryByText("新建提号订单")).toBeNull());
    await waitFor(() => expect(trigger).not.toHaveAttribute("aria-expanded", "true"));

    // 关闭回调清空
    await ui.click(screen.getByRole("button", { name: /关闭新建弹窗/ }));
    await waitFor(() => expect(screen.queryByTestId("create-stub")).toBeNull());

    // 再走一次并模拟新建成功 → 列表刷新
    await ui.click(trigger);
    fireEvent.click(await screen.findByText("新建回收订单"));
    await screen.findByTestId("create-stub");
    await ui.click(screen.getByRole("button", { name: /模拟新建成功/ }));
    await waitFor(() => expect(screen.queryByTestId("create-stub")).toBeNull());
    expect(vi.mocked(ordersApi.listPage).mock.calls.length).toBeGreaterThan(before);
  });

});

it("资金收支切换订单时旧明细保存不阻止新订单", async () => {
  const first = { id: 11, flow_no: "ZC00011", kind: "MANUAL" as const, rebate_id: null, note: "甲费用", direction: "OUT", amount: "25.00", created_at: "2026-11-28T10:30:00", operator_user_ids: [], operator: "管理员" };
  const second = { ...first, id: 12, flow_no: "ZC00012", note: "乙费用" };
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderId === 1 ? [first] : [second]);
  let finish!: (value: typeof first) => void;
  const pending = new Promise<typeof first>((resolve) => { finish = resolve; });
  vi.mocked(orderCashflowsApi.updateDetail).mockImplementation((orderId) => orderId === 1 ? pending : Promise.resolve(second));
  const changed = vi.fn();
  const view = renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={[]} showDetails onClose={() => undefined} onCreated={changed} />, { user: "admin" });
  const rowA = (await screen.findByText("甲费用")).closest("tr")!;
  await ui.click(within(rowA).getByRole("button", { name: "编辑" }));
  await ui.click(within(rowA).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(orderCashflowsApi.updateDetail).toHaveBeenCalledTimes(1));
  expect(within(rowA).getByLabelText("编辑金额")).toBeDisabled();
  expect(within(rowA).getByLabelText("编辑收支备注")).toBeDisabled();
  expect(within(rowA).getByLabelText("编辑创建时间")).toBeDisabled();
  view.rerender(<CashflowModal target={{ orderId: 2, orderNo: "HS0002" }} pools={[]} showDetails onClose={() => undefined} onCreated={changed} />);
  const rowB = (await screen.findByText("乙费用")).closest("tr")!;
  expect(within(rowB).getByRole("button", { name: "编辑" })).toBeEnabled();
  await ui.click(within(rowB).getByRole("button", { name: "编辑" }));
  expect(within(rowB).getByLabelText("编辑金额")).toBeEnabled();
  await ui.click(within(rowB).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(orderCashflowsApi.updateDetail).toHaveBeenCalledWith(2, 12, expect.anything()));
  await act(async () => { finish(first); await pending; });
  expect(message.success).toHaveBeenCalledWith("ZC00011 资金明细已更新");
  expect(screen.getByText("乙费用")).toBeInTheDocument();
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ orderId: 1 }));
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ orderId: 2 }));
});

it("切换订单后旧流水保存失败时提示流水号", async () => {
  const first = { id: 11, flow_no: "ZC00011", kind: "MANUAL" as const, rebate_id: null, note: "甲费用", direction: "OUT", amount: "25.00", created_at: "2026-11-28T10:30:00", operator_user_ids: [], operator: "管理员" };
  const second = { ...first, id: 12, flow_no: "ZC00012", note: "乙费用" };
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderId === 1 ? [first] : [second]);
  let reject!: (reason: Error) => void;
  const pending = new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; });
  vi.mocked(orderCashflowsApi.updateDetail).mockReturnValue(pending);
  const view = renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={[]} showDetails onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  const row = (await screen.findByText("甲费用")).closest("tr")!;
  await ui.click(within(row).getByRole("button", { name: "编辑" }));
  await ui.click(within(row).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(orderCashflowsApi.updateDetail).toHaveBeenCalledTimes(1));
  view.rerender(<CashflowModal target={{ orderId: 2, orderNo: "HS0002" }} pools={[]} showDetails onClose={() => undefined} onCreated={() => undefined} />);
  await screen.findByText("乙费用");
  await act(async () => { reject(new Error("写入失败")); await pending.catch(() => undefined); });
  expect(message.error).toHaveBeenCalledWith(expect.stringMatching(/^ZC00011：.*写入失败$/));
  expect(screen.getByText("乙费用")).toBeInTheDocument();
});

it("资金收支明细查询入口登记的收支并可行内编辑", async () => {
  const rows = [
    { id: 11, flow_no: "ZC00011", kind: "MANUAL" as const, rebate_id: null, note: "修图费", direction: "OUT", amount: "25.00", created_at: "2026-11-28T10:30:00", operator_user_ids: [9], operator: "小轩" },
  ];
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(rows);
  vi.mocked(orderCashflowsApi.updateDetail).mockResolvedValue({ ...rows[0], amount: "35.00", note: "修图费用" });
  const onCreated = vi.fn();
  renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={[]} users={[{ id: 9, username: "xiaoxuan", display_name: "小轩", is_active: true }]} showDetails onClose={() => undefined} onCreated={onCreated} />, { user: "admin" });
  const table = await screen.findByRole("table", { name: "资金明细表" });
  await within(table).findByText("修图费");
  expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(1, "manual");
  expect(within(table).getByRole("columnheader", { name: "创建时间" })).toBeInTheDocument();
  expect(within(table).queryByText("发生日期")).not.toBeInTheDocument();
  const manual = within(table).getByText("修图费").closest("tr")!;
  await ui.click(within(manual).getByRole("button", { name: "编辑" }));
  const note = within(manual).getByLabelText("编辑收支备注");
  await ui.clear(note);
  await ui.type(note, "修图费用");
  const amount = within(manual).getByLabelText("编辑金额");
  await ui.clear(amount);
  await ui.type(amount, "35");
  expect(within(manual).getByLabelText("编辑创建时间")).toBeInTheDocument();
  expect(within(manual).getByRole("combobox", { name: "编辑操作人" })).toBeInTheDocument();
  await ui.click(within(manual).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(orderCashflowsApi.updateDetail).toHaveBeenCalledWith(1, 11, expect.objectContaining({ note: "修图费用", amount: "35", expected: expect.objectContaining({ note: "修图费" }) })));
  expect(within(manual).queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
  expect(onCreated).toHaveBeenCalled();
});
