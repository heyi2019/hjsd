import * as viewport from "@h5/shared/hooks/useH5Viewport";
import { prepareAllocation, takeAllocation } from "@/business/profit_allocation/allocationLoad";
import * as client from "@/shared/api/client";
import { ui, order1, order2, order3, actionAllocationRows, openLedger, tableRow, openRowMenu, modalOf, clickModalOk } from "@fixtures/business/orders/ordersPageSetup";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { OrdersPage } from "@/business/OrdersPage";

import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { allFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { orderLedgerSummary, pageResponse, profitAllocationResponse } from "@fixtures/shared/api/api-responses";
import type { Order } from "@/shared/api/types/orders";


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


// 保存期间弹窗不能主动关闭，但用户可以从工作台的另一条消息切换订单。
function renderAllocationLink() {
  const view = (orderId?: number) => <OrdersPage initialTab="ledger" initialAllocationOrderId={orderId} />;
  const { rerender } = renderLight(view(order1.id), { user: "admin", syncDevUser: true });
  return (orderId?: number) => act(async () => { rerender(view(orderId)); });
}

describe("OrdersPage：订单分润", () => {
  beforeEach(() => {
    vi.mocked(ordersApi.ledgerRow).mockImplementation(async id => id === order2.id ? order2 : order1);
  });

  it("工作台分润预取仅同一会话、订单和导航可领取一次", async () => {
    const current = vi.fn(() => true);
    const session = vi.spyOn(client, "captureApiSession").mockReturnValue(current);
    try {
      vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
      const key = prepareAllocation(order1.id);
      expect(takeAllocation(order2.id, key)).toBeUndefined();
      expect(takeAllocation(order1.id, key + 1)).toBeUndefined();
      await expect(takeAllocation(order1.id, key)).resolves.toMatchObject({ order: { id: order1.id } });
      expect(takeAllocation(order1.id, key)).toBeUndefined();
      expect(profitAllocationApi.allocations).toHaveBeenCalledTimes(1);
      const next = prepareAllocation(order2.id);
      current.mockReturnValue(false);
      expect(takeAllocation(order2.id, next)).toBeUndefined();
    } finally {
      session.mockRestore();
    }
  });

  it("运营人员缺少在职选项时按单人台账姓名回显", async () => {
    await openLedger();
    vi.mocked(ordersApi.ledgerRow).mockResolvedValueOnce({ ...order1, operation_operator: "系统管理员" });
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(profitAllocationResponse([], {
      action_candidates: { BUY: [11], SELL: [22], OPERATION: [1], COMPANY: [] },
    }));
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText("系统管理员")).toBeInTheDocument();
    expect(within(modal).queryByText("1")).not.toBeInTheDocument();
  });

  it("手机只读分润保留订单详情入口", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(profitAllocationResponse([]));
    await openLedger("operator");
    const mobile = vi.spyOn(viewport, "useH5Viewport").mockReturnValue(true);
    try {
      await openRowMenu("HS-2026-0001", "查看分润");
      const modal = await modalOf(/分润 · HS-2026-0001/);
      expect(within(modal).getByText("利润概览")).toBeInTheDocument();
      expect(within(modal).getByRole("button", { name: "查看订单详情" })).toBeEnabled();
      expect(within(modal).getAllByLabelText("比例")[0]).toBeDisabled();
    } finally {
      mobile.mockRestore();
    }
  });

  it("经办人查看分润时不可编辑，表单直接提交也不会写入", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(profitAllocationResponse([]));
    await openLedger("operator");
    await openRowMenu("HS-2026-0001", "查看分润");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getAllByLabelText("比例")[0]).toBeDisabled();
    expect(within(modal).getByRole("button", { name: "查看订单详情" })).toBeEnabled();
    expect(within(modal).queryByRole("button", { name: /^(编辑|保存|确定)$/ })).not.toBeInTheDocument();
    await act(async () => { fireEvent.submit(modal.querySelector("form")!); });
    expect(profitAllocationApi.set).not.toHaveBeenCalled();
  });

  it.each([false, true])("已配置分润须二次确认后按版本取消，手机模式 %s", async mobile => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse(actionAllocationRows, { revision: "v1" }));
    vi.mocked(profitAllocationApi.cancel).mockResolvedValue(profitAllocationResponse([]));
    const size = vi.spyOn(viewport, "useH5Viewport").mockReturnValue(mobile);
    try {
      renderAllocationLink();
      const modal = await modalOf(/分润 · HS-2026-0001/);
      const cancel = within(modal).getByRole("button", { name: "取消分润" });
      await ui.click(cancel);
      await ui.click(await screen.findByRole("button", { name: "保留分润" }));
      expect(profitAllocationApi.cancel).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("button", { name: "确认取消分润" })).toBeNull());
      await ui.click(cancel);
      await ui.click(await screen.findByRole("button", { name: "确认取消分润" }));
      await waitFor(() => expect(profitAllocationApi.cancel).toHaveBeenCalledWith(order1.id, "v1"));
      expect(profitAllocationApi.cancel).toHaveBeenCalledTimes(1);
      expect(profitAllocationApi.set).not.toHaveBeenCalled();
      await waitFor(() => expect(modal).not.toBeVisible());
    } finally {
      size.mockRestore();
    }
  });

  it("首次配置直接填写，已有分润须点击编辑并可取消或保存", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(profitAllocationResponse([]));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    expect(ordersApi.ledgerRow).toHaveBeenCalledWith(order1.id);
    expect(within(first).getByLabelText("账号操作摘要")).toHaveTextContent("seller-001");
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
    fireEvent.click(saved.querySelector(".ant-modal-close") as HTMLElement);
    await waitFor(() => expect(saved).not.toBeVisible());
    expect(screen.queryByText("放弃未保存的修改？")).not.toBeInTheDocument();
    await openRowMenu("HS-2026-0001", "分润配置");
    const reopened = await modalOf(/分润 · HS-2026-0001/);
    await ui.click(within(reopened).getByRole("button", { name: "编辑" }));
    await ui.click(within(reopened).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledOnce());
  });
  it("分润入口以服务端许可为准，缺少许可时不按售出状态推断", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { ...order1, sale_at: "2026-10-03T00:00:00", profit_allocation_allowed: undefined },
      { ...order3, id: 4, order_no: "HS-2026-0004", status: "INSTALLMENT", profit_allocation_allowed: true },
    ]));
    await openLedger();
    const waitingRow = within(tableRow("HS-2026-0001"));
    expect(waitingRow.getByRole("button", { name: "售出" })).toBeEnabled();
    await ui.click(waitingRow.getByRole("button", { name: "更多" }));
    const unavailable = await screen.findByRole("menuitem", { name: "分润配置" });
    expect(unavailable).toHaveAttribute("aria-disabled", "true");
    expect(unavailable).toHaveAttribute("title", "当前订单暂不可配置分润");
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
    const ongoingRow = within(tableRow("HS-2026-0003"));
    expect(ongoingRow.queryByRole("button", { name: "分润配置" })).toBeNull();
    await ui.click(ongoingRow.getByRole("button", { name: "更多" }));
    const unavailable = await screen.findByRole("menuitem", { name: "分润配置" });
    expect(unavailable).toHaveAttribute("aria-disabled", "true");
    expect(unavailable).toHaveAttribute("title", "分期结束后才能配置分润");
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
    vi.mocked(ordersApi.ledgerRow).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order2.id} initialAllocationNotificationId={12} />, { user: "admin", syncDevUser: true });
    await waitFor(() => expect(ordersApi.ledgerRow).toHaveBeenCalledWith(order2.id));
    expect(await screen.findByText("正在读取分润资料…")).toBeVisible();
    expect(screen.queryByLabelText("金额")).not.toBeInTheDocument();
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

  it("同一分润消息离开页面后再次进入仍能打开目标订单", async () => {
    const page = (active: boolean) => <OrdersPage initialTab="ledger" active={active}
      initialAllocationOrderId={order1.id} initialAllocationNotificationId={12} />;
    const { rerender } = renderLight(page(true), { user: "admin", syncDevUser: true });
    const modal = await modalOf(/分润 · HS-2026-0001/);
    rerender(page(false));
    await waitFor(() => expect(modal).not.toBeInTheDocument());
    rerender(page(true));
    expect(await modalOf(/分润 · HS-2026-0001/)).toBeVisible();
    expect(notificationsApi.markReadBatch).toHaveBeenCalledTimes(1);
  });

  it("分润消息目标加载失败时保持未读", async () => {
    vi.mocked(ordersApi.ledgerRow).mockRejectedValueOnce(new Error("订单不可见"));
    renderLight(<OrdersPage initialTab="ledger" initialAllocationOrderId={order2.id} initialAllocationNotificationId={12} />, { user: "admin", syncDevUser: true });
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("订单不可见")));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });
  it("分润弹窗复用不残留 form_extra：取消后打开另一单，自定义字段清空", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([]));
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
    // 第一单：填自定义字段后取消（不 reset 会留在被复用的 allocationForm store 里）。
    await openRowMenu("HS-2026-0001", "分润配置");
    const first = await modalOf(/分润 · HS-2026-0001/);
    // 字段配置按 scope 异步加载，必须等自定义字段渲染出来。
    await ui.type(await within(first).findByLabelText("分润备注"), "上一单的残留值");
    expect(within(first).getByLabelText("分润备注")).toHaveValue("上一单的残留值");
    fireEvent.click(first.querySelector(".ant-modal-close") as HTMLElement);
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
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
    expect(within(modal).getByText("盈利规则1")).toBeVisible();
    expect(companyRate).toHaveValue("25.00");
    fireEvent.change(companyRate, { target: { value: "30" } });
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ allocation_type: "COMPANY", allocation_rate: "30" }),
    ]), undefined, false, "500.00", true, { allocation_type: "SELL", user_id: 9 }, undefined));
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

  it.each([
    ["500.00", "出库日期"],
    ["-500.00", "入库日期"],
    ["39.60", "取消日期"],
  ])("利润 %s 未匹配分润规则时提示对应日期并禁止保存", async (profit, dateLabel) => {
    if (dateLabel === "取消日期") {
      const cancelled: Order = { ...order1, status: "CANCELLED", account_status: "VOID", profit_allocation_allowed: true };
      vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([cancelled]));
      vi.mocked(ordersApi.ledgerRow).mockResolvedValue(cancelled);
    }
    const result = profitAllocationResponse([], {
      order_profit: profit, company_rate: null, allocatable_profit: null,
      company_rate_editable: false, rule_configured: false, profit_rule: null,
    } as never);
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(result);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    expect(within(modal).getByText("该订单" + dateLabel + "未匹配分润规则，请检查" + dateLabel + "和规则有效期。")).toBeInTheDocument();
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
    ]), undefined, false, "0.00", true, { allocation_type: "SELL", user_id: 9 }, undefined));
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
    ]), undefined, false, "500.00", false, { allocation_type: "SELL", user_id: 9 }, undefined));
  });

  it("分润比例和金额按后端总利润即时双向换算，不请求换算接口", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue(profitAllocationResponse([], {
      order_profit: "500.00", allocatable_profit: "300.00",
      totals_by_type: { BUY: { allocation_amount: "101.00", allocation_rate: "20.00" } },
    }));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    const amount = within(modal).getAllByLabelText("金额")[0];
    const rate = within(modal).getAllByLabelText("比例")[0];
    expect(amount).toHaveValue("101.00");
    expect(rate).toHaveValue("20.00");
    expect(rate).not.toHaveAttribute("readonly");
    await act(async () => { fireEvent.change(rate, { target: { value: "25" } }); });
    expect(amount).toHaveValue("125.00");
    await act(async () => { fireEvent.change(amount, { target: { value: "100.00" } }); });
    expect(rate).toHaveValue("20.00");
  });

  it("利润变化导致保存冲突时保留分润草稿", async () => {
    vi.mocked(profitAllocationApi.allocations).mockResolvedValue({ ...profitAllocationResponse([], { order_profit: "500.00" }), revision: "allocation-v1" });
    vi.mocked(profitAllocationApi.set).mockRejectedValueOnce(new Error("订单利润已变化，请重新打开分润配置"));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    fireEvent.change(within(modal).getAllByLabelText("比例")[0], { target: { value: "20" } });
    await clickModalOk(modal);
    expect(await within(modal).findByText(/订单利润已变化，请重新打开分润配置/)).toBeVisible();
    const call = vi.mocked(profitAllocationApi.set).mock.calls[0];
    expect(call[4]).toBe("500.00");
    expect(call[7]).toBe("allocation-v1");
    expect(modal).toBeVisible();
    expect(within(modal).getAllByLabelText("金额")[0]).toHaveValue("100.00");
  });

  it("连续打开不同订单的分润配置，较晚返回的汇总不能覆盖当前订单", async () => {
    let finishFirst!: (result: Awaited<ReturnType<typeof profitAllocationApi.allocations>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof profitAllocationApi.allocations>>>((resolve) => { finishFirst = resolve; });
    vi.mocked(profitAllocationApi.allocations).mockImplementation((id) => id === 1 ? first : Promise.resolve(profitAllocationResponse([], {
      totals_by_type: { BUY: { allocation_amount: "200.00", allocation_rate: "20.00" } },
    })));
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(profitAllocationApi.allocations).toHaveBeenCalledWith(1));
    expect(await screen.findByText("正在读取分润资料…")).toBeVisible();
    await openRowMenu("HS-2026-0001", "分润配置");
    expect(profitAllocationApi.allocations).toHaveBeenCalledTimes(1);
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

  type Allocation = ReturnType<typeof profitAllocationResponse>;
  const invalidAllocations: [string, (data: Allocation) => unknown][] = [
    ["空响应", () => null],
    ["缺少已保存明细", data => ({ ...data, items: undefined })],
    ["缺少公司比例", (data) => ({ ...data, company_rate: undefined })],
    ["公司比例非数字", (data) => ({ ...data, company_rate: "not-a-rate" })],
    ["公司比例超过百分百", (data) => ({ ...data, company_rate: "101.00" })],
    ["可分利润非金额", (data) => ({ ...data, allocatable_profit: "not-money" })],
    ["缺少动作行", (data) => ({ ...data, form_rows: data.form_rows.slice(0, 3) })],
    ["重复动作行", (data) => ({ ...data, form_rows: [...data.form_rows.slice(0, 3), data.form_rows[0]] })],
    ["已选人员 ID 无效", (data) => { data.form_rows[0].employee_ids = [0]; return data; }],
    ["候选人员 ID 无效", (data) => { data.action_candidates.BUY = [-1]; return data; }],
  ];
  for (const key of ["allocation_rate", "allocation_amount"] as const) {
    invalidAllocations.push(["动作行 " + key + " 格式错误", (data) => {
      data.form_rows[0][key] = "invalid";
      return data;
    }]);
  }
  for (const key of ["allocation_allowed", "rule_configured", "company_rate_editable", "needs_adjustment"]) {
    invalidAllocations.push(["缺少 " + key, (data) => ({
      ...data, allocation_allowed: true, rule_configured: true,
      company_rate_editable: false, needs_adjustment: false, [key]: undefined,
    })]);
  }

  it.each(invalidAllocations)("分润响应异常时禁止编辑和保存：%s", async (_problem, corrupt) => {
    const result = corrupt(profitAllocationResponse([]));
    vi.mocked(profitAllocationApi.allocations).mockResolvedValueOnce(result as Allocation);
    await openLedger();
    await openRowMenu("HS-2026-0001", "分润配置");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分润数据不完整，请刷新后重试"));
    expect(screen.queryByText(/分润 · HS-2026-0001/)).not.toBeInTheDocument();
    expect(profitAllocationApi.set).not.toHaveBeenCalled();
  });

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
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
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
    const navigate = renderAllocationLink();
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(first).toBeVisible();
    await navigate(order2.id);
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
    const navigate = renderAllocationLink();
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(first).toBeVisible();
    await navigate(order2.id);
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
    const navigate = renderAllocationLink();
    const first = await modalOf(/分润 · HS-2026-0001/);
    await clickModalOk(first);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalledTimes(1));
    try {
      expect(within(first).getAllByLabelText("金额")[0]).toBeDisabled();
      await navigate();
      await waitFor(() => expect(first).not.toBeVisible());
      await navigate(order1.id);
      const reopened = await modalOf(/分润 · HS-2026-0001/);
      expect(within(reopened).getAllByLabelText("金额")[0]).toBeDisabled();
      await navigate(order2.id);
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
    vi.mocked(ordersApi.ledgerRow).mockResolvedValue({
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
    vi.mocked(ordersApi.ledgerRow).mockResolvedValue({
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
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce({
      ...pageResponse([order1]), summary: orderLedgerSummary({ total_count: 1 }),
    });
    await ui.click(screen.getByRole("combobox", { name: "分润状态筛选" }));
    await ui.click(screen.getByRole("option", { name: "未分润" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ allocation_status: "pending" }), expect.any(AbortSignal)));
    await openRowMenu("HS-2026-0001", "分润配置");
    const modal = await modalOf(/分润 · HS-2026-0001/);
    vi.mocked(ordersApi.executionDetail).mockClear();
    let finish!: (value: never) => void;
    const slowReload = new Promise<never>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(slowReload);
    vi.mocked(ordersApi.ledgerSummary).mockClear();
    vi.mocked(ordersApi.listPage).mockClear();
    await ui.click(within(modal).getByRole("button", { name: "编辑" }));
    await clickModalOk(modal);
    await waitFor(() => expect(profitAllocationApi.set).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /分润 · HS-2026-0001/ })).toBeNull());
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(order1.id, expect.objectContaining({ fresh: true }));
    await act(async () => { finish({ ...pageResponse([]), summary: orderLedgerSummary({ total_count: 0 }) } as never); await slowReload; });
    await waitFor(() => expect(screen.queryByText(order1.order_no)).not.toBeInTheDocument());
    expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({ allocation_status: "pending", include_summary: true }), expect.any(AbortSignal));
    expect(ordersApi.ledgerSummary).not.toHaveBeenCalled();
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
