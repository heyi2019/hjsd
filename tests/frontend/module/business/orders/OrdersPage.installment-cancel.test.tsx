import { ui, order3 as sharedOrder3, installment, openLedger, openRowMenu, modalOf, clickModalOk } from "@fixtures/business/orders/ordersPageSetup";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";

import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { allFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/shared/api/api-responses";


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

const order3 = { ...sharedOrder3, installment_status: "ACTIVE" };
const target = { id: installment.id, order_id: order3.id, inst_no: installment.inst_no, paid_amount: "3000.00" };
const orderDetail = { ...order3, installment_cancel_target: target, installment_cancel_block_reason: null };

describe("OrdersPage：操作与筛选分支", () => {
  it("取消：分期订单按合约取消并提示退款金额", async () => {
    vi.mocked(installmentsApi.cancel).mockRejectedValueOnce(new Error("退款服务不可用"));
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(orderDetail);
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "提前结清");
    // 分期取消要求实际退款金额与退款账户，金额须不超过已收款。
    await ui.type(within(modal).getByLabelText("实际退款金额"), "3000");
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    fireEvent.click(screen.getByRole("button", { name: "确认退款 ¥3,000.00 并终止分期" }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledWith(11, expect.objectContaining({ reason: "提前结清" }), expect.any(String), "ORDER"));
    expect(await within(modal).findByText("退款服务不可用")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认退款 ¥3,000.00 并终止分期" }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledTimes(2));
    // money() 走千分位格式化
    expect(message.success).toHaveBeenCalledWith(expect.stringContaining("退款已登记：¥3,000.00"));
  });

  it("分期终止明确填零可直接保存，不需要退款账户", async () => {
    vi.mocked(installmentsApi.cancel).mockResolvedValueOnce({ refund_amount: "0.00" } as never);
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(orderDetail);
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "无退款");
    const amount = within(modal).getByLabelText("实际退款金额");
    await ui.type(amount, "10.01");
    expect(within(modal).getByText(/保留在订单中 ¥2989.99/)).toBeVisible();
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    await ui.clear(amount);
    await ui.type(amount, "0");
    expect(within(modal).queryByLabelText("退款账户")).toBeNull();
    await ui.click(within(modal).getByRole("button", { name: "确认终止分期" }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledWith(
      11, expect.objectContaining({ refund_amount: "0" }), expect.any(String), "ORDER"));
    expect(vi.mocked(installmentsApi.cancel).mock.calls[0][1]).not.toHaveProperty("refund_pool_id");
    expect(message.success).toHaveBeenCalledWith(expect.stringContaining("本次无退款流水"));
  });

  it("取消分期提交期间锁定取消原因", async () => {
    let finish!: (value: Awaited<ReturnType<typeof installmentsApi.cancel>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof installmentsApi.cancel>>>((resolve) => { finish = resolve; });
    vi.mocked(installmentsApi.cancel).mockReturnValueOnce(pending);
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(orderDetail);
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    const modal = await modalOf(/取消 · INS-1/);
    await ui.type(within(modal).getByLabelText("取消原因"), "退款取消");
    await ui.type(within(modal).getByLabelText("实际退款金额"), "3000");
    await ui.click(within(modal).getByRole("combobox", { name: "退款账户" }));
    await ui.click(await screen.findByRole("option", { name: "投资款荷包" }));
    await ui.click(within(modal).getByRole("button", { name: "确认退款 ¥3,000.00 并终止分期" }));
    await waitFor(() => expect(installmentsApi.cancel).toHaveBeenCalledTimes(1));
    try { expect(within(modal).getByLabelText("取消原因")).toBeDisabled(); }
    finally { await act(async () => { finish({} as never); await pending; }); }
  });

  it("取消分期订单直接采用订单详情指定的合约，不再翻查分期列表", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...orderDetail, installment_cancel_target: { ...target, id: 901, inst_no: "HS0003-FQ-02" },
    });
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    expect(await modalOf(/取消 · HS0003-FQ-02/)).toBeVisible();
    expect(installmentsApi.page).not.toHaveBeenCalled();
  });

  it.each([
    ["缺失", order3],
    ["属于其他订单", { ...orderDetail, installment_cancel_target: { ...target, order_id: 42 } }],
  ] as const)("取消分期时合约%s则提示重试并阻止操作", async (_problem, detail) => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order3]));
    vi.mocked(ordersApi.get).mockResolvedValue(detail);
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("分期合约读取不完整，请重试"));
    expect(screen.queryByRole("dialog")).toBeNull();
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
    vi.mocked(ordersApi.get).mockResolvedValue(orderDetail);
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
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
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...order3, installment_cancel_target: null, installment_cancel_block_reason: "未找到可取消的分期合约",
    });
    await openLedger();
    await openRowMenu("HS-2026-0003", "终止分期");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("未找到可取消的分期合约"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

});
