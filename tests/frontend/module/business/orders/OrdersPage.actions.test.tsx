import { useActionOpening } from "@/business/shared/operations/useActionOpening";
import { installmentListFixture, ui, order1, order2, order3, orders, openLedger, tableRow, openRowMenu, modalOf, clickModalOk } from "@fixtures/business/orders/ordersPageSetup";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { OrdersPage } from "@/business/OrdersPage";
import { H5OrdersList } from "@h5/business/orders/ledger/H5OrdersList";
import { defaultOperatorUserIds } from "@/business/shared/order_detail/editing/editor-utils";
import { CashflowModal } from "@/finance/cashflow/CashflowModal";
import { createOrderCashflow } from "@/finance/cashflow/cashflow-service";
import { useOrderCancellation } from "@/business/orders/actions/useOrderCancellation";
import { createLatestRequest } from "@/shared/hooks/useLatestRequest";

import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { poolsApi } from "@/shared/api/pools.api";
import { allFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { orderCashflowDetails, pageResponse } from "@fixtures/shared/api/api-responses";
import * as format from "@/shared/lib/format";
import * as client from "@/shared/api/client";
import type { Order } from "@/shared/api/types/orders";
import type { Pool } from "@/shared/api/types/finance";


const ordinaryCancelAction = /^(取消入库|取消售出|查看取消选项)$/;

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
vi.mock("@/shared/api/counterparties.api");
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


describe("OrdersPage：操作与筛选分支", () => {
  it("手机从订单列表分别打开买家、卖家和同行档案", async () => {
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
  it("手机从未关联客户的订单摘要进入订单详情", async () => {
    const onOpen = vi.fn();
    renderLight(<H5OrdersList rows={[{ ...order1, customers: [] }]} columns={[{ dataIndex: "order_no" }, { key: "customers" }]}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={onOpen} />);
    const row = await screen.findByRole("button", { name: /HS-2026-0001/ });
    expect(row).not.toHaveTextContent("客户待关联");
    await ui.click(row);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: order1.id }));
  });

  it("手机提号订单提示缺失的供货方", async () => {
    renderLight(<H5OrdersList rows={[{ ...order1, order_type: "TH", supplier_linked: false }]} columns={[{ dataIndex: "order_no" }, { key: "customers" }]}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={() => {}} />);
    expect(await screen.findByRole("button", { name: /HS-2026-0001/ })).toHaveTextContent("供货方待关联");
  });

  it.each(["BUY", "SELL"] as const)("历史订单当前 %s 无可退售出时不可误用早期交易", async (eventType) => {
    const order = { ...order1, account_id: null, status: "COMPLETED", events: [
      { id: 1, event_type: "BUY", is_posted: true, cancellable_amount: "90.00" },
      { id: 2, event_type: "SELL", is_posted: true, cancellable_amount: "100.00" },
      { id: 3, event_type: eventType, is_posted: true, cancellable_amount: "0.00" },
    ] } as Order;
    const actionRequest = createLatestRequest();
    const { result } = renderHook(() => useOrderCancellation({ selectedOrder: order, setSelectedOrder: vi.fn(),
      load: vi.fn(), refreshCachedLedgerDetail: vi.fn(), actionRequest }));
    renderLight(<Form form={result.current.cancelForm} />);
    await act(async () => result.current.openCancelTransaction());
    expect(result.current.cancelOrderTarget).toBeNull();
    expect(message.error).toHaveBeenCalledWith("当前订单没有可退款的售出流水");
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
    expect(ordersApi.cancel).not.toHaveBeenCalled();
  });

  it("取消信息加载期间同单只读取一次，失败后可以重试", async () => {
    let fail!: (reason: Error) => void;
    const order = order1 as Order;
    vi.mocked(ordersApi.get).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; })).mockResolvedValueOnce(order);
    const { result } = renderHook(() => {
      const { request, track, feedback } = useActionOpening(true);
      const cancellation = useOrderCancellation({ selectedOrder: order, setSelectedOrder: vi.fn(), load: vi.fn(),
        refreshCachedLedgerDetail: vi.fn(), actionRequest: request });
      return { ...cancellation, feedback, openCancelTransaction: track("取消交易", cancellation.openCancelTransaction) };
    });
    renderLight(<><Form form={result.current.cancelForm} />{result.current.feedback}</>);
    let first!: Promise<void>;
    act(() => {
      first = result.current.openCancelTransaction(order);
      expect(result.current.openCancelTransaction(order)).toBe(first);
    });
    expect(await screen.findByText("正在读取资料…")).toBeInTheDocument();
    expect(ordersApi.get).toHaveBeenCalledTimes(1);
    await act(async () => { fail(new Error("读取失败")); await first; });
    expect(screen.queryByText("正在读取资料…")).toBeNull();
    expect(message.error).toHaveBeenCalledWith("读取失败");
    await act(async () => result.current.openCancelTransaction(order));
    expect(ordersApi.get).toHaveBeenCalledTimes(2);
    expect(result.current.cancelOrderTarget?.id).toBe(order.id);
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
  it("手机订单无权查看分期时隐藏已收栏，有权查看时保留零元", async () => {
    renderLight(<H5OrdersList
      rows={[
        { ...order3, status: "INSTALLMENT", installment_paid: null, installment_display_status: null },
        { ...order3, id: 8, order_no: "HS0008", status: "INSTALLMENT", installment_paid: "0.00" },
      ]}
      columns={[{ dataIndex: "order_no" }]} loading={false} error={false} page={1} pageSize={10} total={2}
      onPageChange={() => {}} onOpen={() => {}}
    />);
    expect(await screen.findByRole("button", { name: /HS-2026-0003/ })).not.toHaveTextContent("分期已收");
    expect(screen.getByRole("button", { name: /HS0008/ })).toHaveTextContent("分期已收 ¥0.00");
  });
  it("手机订单追偿收齐后显示待确认结清，不能显示为普通违约或已结清", async () => {
    renderLight(<H5OrdersList
      rows={[{ ...order3, status: "INSTALLMENT", installment_status: "DEFAULTED", installment_display_status: "RECOVERY_PENDING" }]}
      columns={[{ dataIndex: "order_no" }]} loading={false} error={false} page={1} pageSize={10} total={1}
      onPageChange={() => {}} onOpen={() => {}}
    />);
    expect(await screen.findByLabelText("合约状态：待确认结清")).toBeVisible();
    expect(screen.getByRole("button", { name: /HS-2026-0003/ })).not.toHaveTextContent(/违约|已结清|RECOVERY_PENDING/);
  });
  it.each(["ACTIVE", "SETTLED", "CLOSED"] as const)("手机查看 %s 分期订单摘要中的订单号与售出金额", async (status) => {
    renderLight(<H5OrdersList
      rows={[{ ...order3, status: "INSTALLMENT", installment_display_status: status }]}
      columns={[{ dataIndex: "order_no" }, { dataIndex: "sale_amount" }]} loading={false} error={false} page={1} pageSize={10} total={1}
      onPageChange={() => {}} onOpen={() => {}} />);
    const row = await screen.findByRole("button", { name: /售出金额/ });
    const group = row.querySelector(".h5-card-meta");
    expect(group).toHaveTextContent(`${order3.order_no}售出金额`);
    expect(row).not.toHaveTextContent("还款中");
    expect(row).not.toHaveTextContent("已结清");
    expect(row).not.toHaveTextContent("已关闭");
    expect(row).toHaveTextContent("分期已收 ¥3,000.00");
  });
  it("手机台账只展示已核算且有权查看的分期和取消利润", async () => {
    const installment: Order = { ...order3, order_type: "HS", status: "INSTALLMENT", account_status: "SOLD" };
    const rows: Order[] = [
      { ...installment, installment_status: "SETTLED", profit_base: "100.00" },
      { ...installment, installment_status: "CLOSED", profit_base: "-40.00" },
      { ...installment, installment_status: "DELIVERED", profit_base: "0.00" },
      { ...installment, installment_status: "ACTIVE", profit_base: "-40.00" },
      { ...installment, installment_status: "SETTLED", profit_base: null },
      { ...order1, status: "CANCELLED", account_status: "VOID", profit_base: "0.00",
        cancellation_profit_date: "2026-12-02", profit_allocation_allowed: false },
    ];
    const props = { rows: rows.map((row, i) => ({ ...row, id: i + 1, order_no: "HS000" + i })),
      loading: false, error: false, page: 1, pageSize: 10, total: rows.length, onPageChange: () => {}, onOpen: () => {} };
    const view = renderLight(<H5OrdersList {...props} columns={[{ dataIndex: "order_no" }, { dataIndex: "profit_base" }]} />);
    const card = (i: number) => screen.getByRole("button", { name: new RegExp("HS000" + i) });
    expect(await screen.findByRole("button", { name: /HS0000/ })).toHaveTextContent("利润 ¥100.00");
    expect(card(1)).toHaveTextContent("利润 ¥-40.00");
    expect(card(2)).toHaveTextContent("利润 ¥0.00");
    expect(card(3)).not.toHaveTextContent("利润");
    expect(card(4)).not.toHaveTextContent("利润");
    expect(card(5)).toHaveTextContent("利润 ¥0.00");
    view.rerender(<H5OrdersList {...props} columns={[{ dataIndex: "order_no" }]} />);
    expect(card(0)).not.toHaveTextContent("利润");
    expect(card(5)).not.toHaveTextContent("利润");
  });
  it("手机订单列表显示最终取消单的实际亏损与未分润状态", async () => {
    const row: Order = { ...order1, status: "CANCELLED", account_status: "VOID", profit_base: "-95.40",
      cancellation_profit_date: "2026-12-02", profit_allocation_allowed: true, allocation_status: "pending" };
    renderLight(<H5OrdersList rows={[row]} columns={[{ dataIndex: "order_no" }, { dataIndex: "profit_base" }, { dataIndex: "allocation_status" }]}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={() => {}} />);
    const card = await screen.findByRole("button", { name: /HS-2026-0001/ });
    expect(card).toHaveTextContent("未分润");
    expect(card).toHaveTextContent(/利润 .*95.40/);
    expect(card).not.toHaveTextContent("售出金额");
  });
  it("手机订单分润标签独立打开对应订单，受限订单只显示状态", async () => {
    const onOpen = vi.fn();
    const onAllocation = vi.fn();
    const rows: Order[] = [
      { ...order1, allocation_status: "pending", profit_allocation_allowed: true },
      { ...order2, allocation_status: "allocated", profit_allocation_allowed: true },
      { ...order1, id: 30, order_no: "HS0030", allocation_status: "pending", profit_allocation_allowed: false },
    ];
    renderLight(<H5OrdersList rows={rows} columns={[{ dataIndex: "order_no" }, { dataIndex: "allocation_status" }]}
      loading={false} error={false} page={1} pageSize={10} total={3} onPageChange={() => {}}
      onOpen={onOpen} onAllocation={onAllocation} />);
    fireEvent.click(await screen.findByRole("button", { name: "未分润，打开分润" }));
    fireEvent.click(screen.getByRole("button", { name: "已分润，打开分润" }));
    expect(onAllocation.mock.calls).toEqual([[rows[0]], [rows[1]]]);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /HS-2026-0001/ }));
    expect(onOpen).toHaveBeenCalledWith(rows[0]);
    expect(screen.getByRole("button", { name: /HS0030/ })).toHaveTextContent("未分润");
  });
  it("手机已完成订单紧凑卡片按利润、成本排列金额", async () => {
    const row: Order = { ...order1, status: "COMPLETED", account_status: "SOLD",
      profit_base: "1400.00", cost_amount: "7200.00", sale_amount: "8600.00", sale_at: "2026-12-26T15:28:30" };
    renderLight(<H5OrdersList rows={[row]} columns={["order_no", "profit_base", "cost_amount", "sale_amount", "sale_at"].map(dataIndex => ({ dataIndex }))}
      loading={false} error={false} page={1} pageSize={10} total={1} onPageChange={() => {}} onOpen={() => {}} />);
    const card = await screen.findByRole("button", { name: /HS-2026-0001/ });
    expect(card).toHaveTextContent(/利润 ¥1,400\.00\s*成本 ¥7,200\.00/);
    expect(card).not.toHaveTextContent("¥8,600.00");
    expect(card).toHaveTextContent(/HS-2026-0001\s*出库 2026-12-26/);
    expect(card).not.toHaveTextContent("15:28");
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
  it("台账更多菜单首次键盘打开，退出后可在同一行再次打开", async () => {
    await openLedger();
    const row = within(tableRow("HS-2026-0001"));
    const more = () => row.getByRole("button", { name: "更多" });
    act(() => more().focus());
    await ui.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    // rc-dropdown 使用浏览器的 keyCode 识别 Esc，jsdom 不会从 key 自动补齐。
    fireEvent.keyDown(document.activeElement!, { key: "Escape", keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(more()).toHaveFocus();
    await ui.click(more());
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });

  it("订单台账保留凭证，管理员也不显示物理删除入口", async () => {
    await openLedger();
    const row = within(tableRow("HS-2026-0001"));
    expect(row.queryByRole("button", { name: "删除" })).toBeNull();
    await ui.click(row.getByRole("button", { name: "更多" }));
    expect(within(await screen.findByRole("menu")).queryByRole("menuitem", { name: "删除" })).toBeNull();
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

  it("分期首次页签预读交给列表一次，切换历史记录后重新读取", async () => {
    const { prepareInstallmentTab, readContractPage } = await import("@/business/installments/installmentEntry");
    const { readListDefaults } = await import("@/shared/lib/lists/listColumns");
    const original = window.location.href;
    const state = window.history.state;
    installmentListFixture.mockResolvedValue([]);
    try {
      window.history.replaceState({ key: "first" }, "", "#/business/collections");
      const { pageSize, sortDesc } = await readListDefaults("INSTALLMENT");
      const query = { contract_type: "STOCK_SALE", limit: pageSize, sort_desc: sortDesc, offset: 0 };
      await prepareInstallmentTab();
      await readContractPage(query);
      expect(installmentListFixture).toHaveBeenCalledTimes(1);
      await prepareInstallmentTab();
      window.history.replaceState({ key: "second" }, "", "#/business/collections");
      await readContractPage(query);
      expect(installmentListFixture).toHaveBeenCalledTimes(3);
    } finally {
      window.history.replaceState(state, "", original);
    }
  });

  it("路由切入分期后从历史记录离开，再点分期只刷新一次且不重复首次预读", async () => {
    const entry = await import("@/business/installments/installmentEntry");
    const prepare = vi.spyOn(entry, "prepareInstallmentTab");
    installmentListFixture.mockResolvedValue([]);
    try {
      const view = renderLight(<OrdersPage initialTab="ledger" />, { user: "admin" });
      view.rerender(<OrdersPage initialTab="collections" />);
      await waitFor(() => expect(installmentListFixture).toHaveBeenCalledTimes(1));
      view.rerender(<OrdersPage initialTab="ledger" />);
      await waitFor(() => expect(screen.getByRole("tab", { name: "订单台账" })).toHaveAttribute("aria-selected", "true"));
      fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
      await waitFor(() => expect(installmentListFixture).toHaveBeenCalledTimes(2));
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
    }
  });

  it("切走再切回「分期与回款」会重拉分期列表（切入即刷新）", async () => {
    installmentListFixture.mockResolvedValue([]);
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    // 首次切入列表只读一次，避免重复请求
    expect(installmentListFixture).toHaveBeenCalledTimes(1);
    const callsAfterFirstEntry = installmentListFixture.mock.calls.length;

    fireEvent.click(screen.getByRole("tab", { name: "订单台账" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "订单台账" })).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));

    await waitFor(() =>
      expect(installmentListFixture.mock.calls.length).toBeGreaterThan(callsAfterFirstEntry),
    );
  });

  it("手机分期与回款通过逾期合约指标筛选订单", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    installmentListFixture.mockResolvedValue([]);
    renderLight(<MemoryRouter initialEntries={["/business/collections"]}><OrdersPage initialTab="collections" /></MemoryRouter>, { user: "admin" });
    await screen.findByRole("tab", { name: "分期与回款" });
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    expect(await screen.findByText("暂无分期合约")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: /逾期合约/ }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OVERDUE" })));
    expect(screen.queryByRole("button", { name: "标记逾期" })).toBeNull();
  });

  it("电脑端分期直接筛选逾期合约，无需手工标记", async () => {
    installmentListFixture.mockResolvedValue([]);
    await openLedger();
    fireEvent.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /标记逾期/ })).toBeNull();
    await ui.click(screen.getByRole("button", { name: /逾期合约/ }));
    await waitFor(() => expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OVERDUE" })));
  });

  it("编辑有登记事件订单：统一编辑入口仍可打开库存详情", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      {
        ...order1,
        events: [{ id: 1, event_no: "EV-1", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", is_posted: true, cancellable_amount: "1000.00" }],
      },
    ]));
    await openLedger();
    const row = within(tableRow("HS-2026-0001"));
    await ui.click(row.getByRole("button", { name: "更多" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: "编辑账号" })).toBeNull();
    await ui.click(menu.getByRole("menuitem", { name: "编辑" }));
    // 详情与表单资料并行加载后才会展开编辑行。
    const save = await screen.findByRole("button", { name: "保存修改" }, { timeout: 5000 });
    expect(save).toBeVisible();
    expect(screen.queryByLabelText("编辑游戏账号/产品")).toBeNull();
  });

  it.each(["分润配置", "资金收支"])("打开%s时订单与辅助数据并行加载", async (action) => {
    await openLedger();
    let finish!: (order: Order) => void;
    const pending = new Promise<Order>((resolve) => { finish = resolve; });
    const fetchOrder = action === "分润配置" ? ordersApi.ledgerRow : ordersApi.get;
    vi.mocked(fetchOrder).mockReturnValueOnce(pending);
    vi.mocked(employeesApi.list).mockClear();
    vi.mocked(profitAllocationApi.allocations).mockClear();
    vi.mocked(poolsApi.list).mockClear();
    await openRowMenu("HS-2026-0001", action);
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalled());
    expect(fetchOrder).toHaveBeenCalledWith(1);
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
      await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
      await waitFor(() => expect(second).not.toBeVisible());
    }
    await act(async () => finishFirst(order1));
    expect(screen.queryByRole("dialog", { name: /资金收支 · HS-2026-0001/ })).toBeNull();
    if (action === "关闭") {
      expect(screen.queryByRole("dialog", { name: /资金收支 · DG-2026-0002/ })).toBeNull();
    } else {
      expect(second).toBeVisible();
      expect(within(second).getByLabelText("金额")).toHaveValue("200");
      await ui.click(within(second).getByRole("button", { name: "保存" }));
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
    await ui.click(within(first).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(first).toBeVisible();
    // 提交中不能关闭，直接触发台账切单，验证旧响应不会写入新单。
    await openRowMenu("DG-2026-0002", "资金收支");
    let second = await modalOf(/资金收支 · DG-2026-0002/);
    expect(within(second).getByRole("button", { name: /保存/ })).not.toHaveClass("ant-btn-loading");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(second).not.toBeVisible());
    await openRowMenu("HS-2026-0001", "资金收支");
    const firstAgain = await modalOf(/资金收支 · HS-2026-0001/);
    expect(within(firstAgain).getByRole("button", { name: /保存/ })).toHaveClass("ant-btn-loading");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(firstAgain).toBeVisible();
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
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", status: "ACTIVE" }];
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
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { imagePreviews: true }));
    expect(orderFormFieldsApi.list).toHaveBeenCalledWith("SALEREC", true);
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

  it("运营：订单台账提供描述快捷入口并登记 DESCRIPTION 业务事件", async () => {
    await openLedger();
    await ui.click(within(tableRow("HS-2026-0001")).getByRole("button", { name: "更多" }));
    await ui.click(await screen.findByRole("menuitem", { name: "运营" }));
    await ui.click(await screen.findByRole("menuitem", { name: "描述" }));
    const descriptionInput = await screen.findByPlaceholderText("补充账号等级、资源、限制等信息");
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(1, { imagePreviews: true });
    const modal = descriptionInput.closest(".ant-modal-content") as HTMLElement;
    await ui.type(descriptionInput, "台账补充描述");
    await ui.click(within(modal).getByRole("button", { name: "保存描述" }));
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
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([{ ...order1, cost_amount: "997.00" }]));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1, account_game_type: undefined, account_game_account: undefined,
      events: [{ id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "1000.00" }],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    const summary = within(within(modal).getByLabelText("账号操作摘要"));
    expect(summary.getByText("seller-001")).toBeInTheDocument();
    expect(summary.getByText("原神")).toBeInTheDocument();
    expect(summary.getByText("¥997.00")).toBeInTheDocument();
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

  it("取消订单时账号已变更，摘要不沿用旧账号和成本", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([{ ...order1, cost_amount: "997.00" }]));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order1, account_id: 88, account_game_type: undefined, account_game_account: undefined,
      events: [{ id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" }],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    const summary = within(modal).getByLabelText("账号操作摘要");
    expect(summary).toHaveTextContent(order1.order_no);
    expect(summary).not.toHaveTextContent(/seller-001|原神|997\.00/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("100.00");
  });

  it("零元重新入库后取消只退出本次库存，不退前一轮买入款", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [
      { id: 103, event_type: "BUY", amount: "0.00", is_posted: true, cancellable_amount: "0.00" },
      { id: 101, event_type: "BUY", amount: "100.00", is_posted: true, cancellable_amount: "100.00", pool_id: 7 },
      { id: 102, event_type: "SELL", amount: "200.00", is_posted: true, cancellable_amount: "200.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu(order1.order_no, ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "退出本轮库存");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(ordersApi.inventoryOffsale).mock.calls[0][1];
    expect(payload.amount).toBe("0.00");
    expect(payload.offset_event_id).toBeUndefined();
    expect(payload.pool_id).toBeUndefined();
  });

  it("重开买入业务日期较早时仍按售出前取消处理", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, events: [
      { id: 103, event_no: "EV-103", order_id: 1, event_type: "BUY", amount: "80.00", occurred_on: "2026-01-02", pool_id: 7, is_posted: true, cancellable_amount: "80.00" },
      { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "100.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "100.00" },
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "200.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "200.00" },
    ] } as Order);
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-CANCEL-ASYNC-01", ordinaryCancelAction);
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
    const pools = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", status: "ACTIVE" }] as Pool[];
    vi.mocked(poolsApi.list).mockReturnValueOnce(firstPools).mockResolvedValue(pools);
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalled());
    await openRowMenu("HS-2026-0002", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const first = await modalOf(/取消 · HS-2026-0001/);
    fireEvent.change(within(first).getByLabelText("取消原因"), { target: { value: "第一单" } });
    await clickModalOk(first);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(first).toBeVisible();
    await openRowMenu("HS-2026-0002", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toBeInTheDocument();
    expect(within(modal).getByLabelText("收款账户")).toBeInTheDocument();
    expect(modal).toHaveTextContent("取消后账号退出库存，原有资金收支仍计入利润。");
    expect(within(modal).queryByLabelText("入账金额")).toBeNull();
    expect(within(modal).queryByLabelText("入账账户")).toBeNull();
    await ui.click(within(modal).getByLabelText("收款账户"));
    await ui.click((await screen.findAllByText("投资款荷包"))[1]);
    await ui.type(within(modal).getByLabelText("取消原因"), "对方退款");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ pool_id: 7, operator_user_ids: expect.arrayContaining([expect.any(Number)]) }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(1,
      expect.objectContaining({ amount: "0.00", reason: "取消交易", form_extra: { receipt: "凭据A" } }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("售出后退款默认原账户且可改选实际付款账户", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 7, code: "A", name: "原收款账户", status: "ACTIVE" },
      { id: 8, code: "B", name: "其他账户", status: "ACTIVE" },
    ]);
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "500.00" },
    ] });
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    await ui.click(within(modal).getByLabelText("付款账户"));
    await ui.click(await screen.findByText("其他账户", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "退款回库");
    await clickModalOk(modal);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(1, expect.objectContaining({ pool_id: 8 }), expect.any(String)));
  });

  it("取消售出跨日重试沿用同一日期与幂等键", async () => {
    let date = "2026-11-30";
    const todaySpy = vi.spyOn(format, "today").mockImplementation(() => date);
    vi.mocked(ordersApi.get).mockResolvedValue({ ...order1, status: "COMPLETED", events: [
      { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "500.00" },
    ] });
    vi.mocked(ordersApi.postEvent).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({ event: { amount: "500.00" } } as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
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
        { id: 101, event_no: "EV-101", order_id: 1, event_type: "BUY", amount: "1000.00", occurred_on: "2026-10-01", pool_id: 7, is_posted: true, cancellable_amount: "1000.00" },
        { id: 102, event_no: "EV-102", order_id: 1, event_type: "SELL", amount: "500.00", occurred_on: "2026-10-02", pool_id: 7, is_posted: true, cancellable_amount: "500.00" },
      ],
    });
    await openLedger();
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    const modal = await modalOf(/取消 · HS-2026-0001/);
    expect(within(modal).getByLabelText("退款金额")).toBeInTheDocument();
    expect(within(modal).getByLabelText("付款账户")).toBeInTheDocument();
    expect(within(modal).queryByLabelText("售出流水")).toBeNull();
    // 售出取消复用统一冲销弹窗，来源 SELL 流水已由页面内部选定。
    expect(within(modal).getByText("可退客户金额")).toHaveTextContent("可退客户金额 ¥500.00");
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
    await openRowMenu("HS-2026-0001", ordinaryCancelAction);
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("detail fail")));
  });

  // 原三条（弹窗开关 / P2-190 菜单收起 / 成功后刷新列表）同一入口同一夹具，合并为一次挂载。
  it("新建订单：菜单收起、弹窗开关与成功后刷新列表", async () => {
    await openLedger();
    const before = vi.mocked(ordersApi.listPage).mock.calls.length;
    const trigger = screen.getByRole("button", { name: /新建订单/ });

    await ui.click(trigger);
    for (const label of ["新建回收订单", "新建提号订单", "新建代挂订单"]) {
      expect(await screen.findByText(label)).toBeInTheDocument();
    }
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
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderCashflowDetails([orderId === 1 ? first : second], { count_out: 1, total_out: orderId === 1 ? first.amount : second.amount }));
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
  vi.mocked(orderCashflowsApi.listDetails).mockImplementation(async (orderId) => orderCashflowDetails([orderId === 1 ? first : second], { count_out: 1, total_out: orderId === 1 ? first.amount : second.amount }));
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
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails(rows, { count_out: 1, total_out: "25.00" }));
  vi.mocked(orderCashflowsApi.updateDetail).mockResolvedValue({ ...rows[0], amount: "35.00", note: "修图费用" });
  const onCreated = vi.fn();
  renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={[]} users={[{ id: 9, username: "xiaoxuan", display_name: "小轩", is_active: true }]} showDetails onClose={() => undefined} onCreated={onCreated} />, { user: "admin" });
  const table = await screen.findByRole("table", { name: "资金明细表" });
  await within(table).findByText("修图费");
  expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(1, "manual");
  fireEvent.click(await screen.findByRole("button", { name: "共 1 笔" }));
  expect((await screen.findByText("总支出")).parentElement).toHaveTextContent("25.00");
  expect(screen.getByText("总支出").parentElement).toHaveTextContent("1 笔");
  expect(screen.getByText("总收入").parentElement).toHaveTextContent("0 笔");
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
