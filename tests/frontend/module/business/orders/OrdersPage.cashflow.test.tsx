import { ui, orders, types, openLedger, tableRow, openRowMenu, modalOf, clickModalOk } from "@fixtures/ordersPageSetup";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { OrdersPage } from "@/business/OrdersPage";
import { CashflowModal } from "@/finance/cashflow/CashflowModal";
import type { CashflowTarget } from "@/finance/cashflow/types";

import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { allFormFields } from "@fixtures/orderFormFieldsSeed";
import { today } from "@/shared/lib/format";
import * as format from "@/shared/lib/format";
import * as client from "@/shared/api/client";
import type { Pool } from "@/shared/api/types/finance";

it("资金收支备注为单行并可通过右上角关闭", async () => {
  const onClose = vi.fn();
  renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={[]} onClose={onClose} onCreated={() => undefined} />, { user: "admin" });
  const modal = await screen.findByRole("dialog", { name: /资金收支 · HS0001/ });
  expect(within(modal).queryByRole("button", { name: /^(取消|Cancel)$/ })).not.toBeInTheDocument();
  expect(within(modal).getByRole("button", { name: "保存" })).toBeInTheDocument();
  expect(within(modal).getByLabelText("收支备注").tagName).toBe("INPUT");
  await userEvent.click(within(modal).getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("订单资金收支优先显示默认账户", async () => {
  const choices = [
    { id: 1, code: "A", name: "账户甲", pool_type: "OPERATING", status: "ACTIVE", is_default: false },
    { id: 2, code: "B", name: "默认账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true },
  ];
  renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={choices} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("默认账户"));
});

it("资金收支字段配置失败时禁用保存，重试成功后恢复", async () => {
  vi.mocked(orderFormFieldsApi.list).mockRejectedValueOnce(new Error("配置服务不可用"));
  const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
  renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS0001" }} pools={pools} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  const modal = await screen.findByRole("dialog", { name: /资金收支 · HS0001/ });
  expect(await within(modal).findByText(/字段配置加载失败/)).toBeInTheDocument();
  expect(within(modal).getByRole("button", { name: "保存" })).toBeDisabled();
  await userEvent.click(within(modal).getByRole("button", { name: "重新加载" }));
  await waitFor(() => expect(within(modal).getByRole("button", { name: "保存" })).toBeEnabled());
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


describe("OrdersPage：操作与筛选分支", () => {
  it("订单资金收支金额为零时提示并阻止提交", async () => {
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "0.00" } });
    fireEvent.change(within(modal).getByLabelText("收支备注"), { target: { value: "补充收支" } });
    await clickModalOk(modal);
    expect(await within(modal).findByText("金额必须大于 0")).toBeVisible();
    expect(orderCashflowsApi.create).not.toHaveBeenCalled();
  });

  it("登记资金收支后刷新已缓存的订单详情和统计", async () => {
    vi.mocked(orderCashflowsApi.create).mockResolvedValue({} as never);
    await openLedger();
    fireEvent.click(tableRow("HS-2026-0001").querySelector(".ant-table-row-expand-icon") as HTMLElement);
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { imagePreviews: true }));
    await waitFor(() => expect(document.querySelector(".ant-table-expanded-row .order-detail")).toBeInTheDocument());
    vi.mocked(ordersApi.executionDetail).mockClear();
    vi.mocked(ordersApi.ledgerSummary).mockClear();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "100" } });
    fireEvent.change(within(modal).getByLabelText("收支备注"), { target: { value: "补充收支" } });
    await clickModalOk(modal);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true, imagePreviews: true }));
    expect(ordersApi.ledgerSummary).toHaveBeenCalled();
  });

  it("资金收支保存后不等待后台刷新即可登记另一单", async () => {
    let finishReload!: () => void;
    const slowReload = new Promise<void>((resolve) => { finishReload = resolve; });
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
    const onCreated = vi.fn().mockReturnValueOnce(slowReload).mockResolvedValue(undefined);
    vi.mocked(orderCashflowsApi.create).mockResolvedValue({} as never);
    function Probe() {
      const [target, setTarget] = useState<CashflowTarget | null>(null);
      return <><button onClick={() => setTarget({ orderId: 1, orderNo: "HS-2026-0001" })}>选择甲</button>
        <button onClick={() => setTarget({ orderId: 2, orderNo: "DG-2026-0002" })}>选择乙</button>
        <CashflowModal target={target} pools={pools} onClose={() => setTarget(null)} onCreated={onCreated} /></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "选择甲" }));
    const first = await modalOf(/资金收支 · HS-2026-0001/);
    fireEvent.change(within(first).getByLabelText("金额"), { target: { value: "100" } });
    fireEvent.change(within(first).getByLabelText("收支备注"), { target: { value: "第一单" } });
    await clickModalOk(first);
    await waitFor(() => expect(first).not.toBeVisible());
    await ui.click(screen.getByRole("button", { name: "选择乙" }));
    const second = await modalOf(/资金收支 · DG-2026-0002/);
    fireEvent.change(within(second).getByLabelText("金额"), { target: { value: "200" } });
    fireEvent.change(within(second).getByLabelText("收支备注"), { target: { value: "第二单" } });
    fireEvent.submit(within(second).getByLabelText("金额").closest("form")!);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledWith(2, expect.objectContaining({ amount: "200" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ orderId: 1 }));
    await act(async () => finishReload());
  });

  it("资金收支已保存但刷新失败时，提示刷新而不误报保存失败", async () => {
    vi.mocked(orderCashflowsApi.create).mockResolvedValue({} as never);
    vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
    renderLight(<CashflowModal target={{ orderId: 1, orderNo: "HS-2026-0001" }} pools={pools} onClose={() => undefined} onCreated={async () => { throw new Error("刷新失败"); }} />, { user: "admin" });
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "100" } });
    fireEvent.change(within(modal).getByLabelText("收支备注"), { target: { value: "测试" } });
    await clickModalOk(modal);
    await waitFor(() => expect(message.warning).toHaveBeenCalledWith("资金收支已登记，但刷新失败，请手动刷新"));
    expect(message.error).not.toHaveBeenCalled();
  });

  it("资金收支切换订单后恢复当前操作人", async () => {
    const users = [{ id: 1, username: "admin", display_name: "管理员", is_active: true }];
    const props = { pools: [], users, showOperator: true, onClose: () => undefined, onCreated: () => undefined };
    const view = renderLight(<CashflowModal {...props} target={{ orderId: 1, orderNo: "HS0001" }} />, { user: "admin" });
    let modal = await modalOf(/资金收支 · HS0001/);
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    view.rerender(<CashflowModal {...props} target={{ orderId: 2, orderNo: "HS0002" }} />);
    modal = await modalOf(/资金收支 · HS0002/);
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it("同一订单对象刷新时保留资金收支草稿", async () => {
    const target = { orderId: 1, orderNo: "HS-2026-0001" };
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
    const view = renderLight(<CashflowModal target={target} pools={pools} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    await act(async () => {
      fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "500" } });
      fireEvent.change(within(modal).getByLabelText("收支备注"), { target: { value: "客户取消" } });
      view.rerender(<CashflowModal target={{ ...target }} pools={pools} onClose={() => undefined} onCreated={() => undefined} />);
    });
    expect(within(modal).getByLabelText("金额")).toHaveValue("500");
    expect(within(modal).getByLabelText("收支备注")).toHaveValue("客户取消");
  });

  it("资金收支登记期间显示进度并防止重复写入", async () => {
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    vi.mocked(orderCashflowsApi.create).mockReturnValue(pending);
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("李四"));
    await ui.type(within(modal).getByLabelText("金额"), "500");
    await ui.type(within(modal).getByLabelText("收支备注"), "客户取消");
    const form = within(modal).getByLabelText("金额").closest("form")!;
    await act(async () => { fireEvent.submit(form); });
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1));
    expect(within(modal).getByLabelText("金额")).toBeDisabled();
    expect(within(modal).getByLabelText("收支备注")).toBeDisabled();
    expect(within(modal).getByRole("combobox", { name: "资金账户" })).toBeDisabled();
    await act(async () => { fireEvent.submit(form); });
    expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1);
    // pending 时 antd Button 的可访问名会被 loading 图标污染（如「loading 保存」），
    // 故用正则匹配动作词，与规范 §9 的「非 loading 态优先精确匹配」互补。
    expect(within(modal).getByRole("button", { name: /保存/ })).toHaveClass("ant-btn-loading");
    await act(async () => { finish({} as never); await pending; });
  });

  it("资金收支同一草稿重试复用幂等键，完成后新草稿使用新键", async () => {
    const pools: Pool[] = [{ id: 7, code: "HJ_INVEST", name: "投资款荷包", pool_type: "INVEST", status: "ACTIVE" }];
    vi.mocked(orderCashflowsApi.create).mockReset().mockRejectedValueOnce(new Error("网络超时")).mockResolvedValue({} as never);
    function Probe() {
      const [target, setTarget] = useState<CashflowTarget | null>(null);
      return <><button onClick={() => setTarget({ orderId: 1, orderNo: "HS-2026-0001" })}>打开资金收支</button>
        <button onClick={() => setTarget((current) => current && { ...current })}>刷新当前订单</button>
        <CashflowModal target={target} pools={pools} onClose={() => setTarget(null)} onCreated={() => undefined} /></>;
    }
    renderLight(<Probe />, { user: "admin" });
    const openDraft = async () => {
      await ui.click(screen.getByRole("button", { name: "打开资金收支" }));
      const modal = await modalOf(/资金收支 · HS-2026-0001/);
      fireEvent.change(within(modal).getByLabelText("金额"), { target: { value: "100" } });
      fireEvent.change(within(modal).getByLabelText("收支备注"), { target: { value: "测试" } });
      return modal;
    };
    const modal = await openDraft();
    await clickModalOk(modal);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(modal).getByText(/网络超时/)).toBeVisible());
    await ui.click(screen.getByRole("button", { name: "刷新当前订单", hidden: true }));
    await clickModalOk(modal);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(2));
    const first = vi.mocked(orderCashflowsApi.create).mock.calls[0][2];
    const retry = vi.mocked(orderCashflowsApi.create).mock.calls[1][2];
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(retry).toBe(first);
    expect(vi.mocked(orderCashflowsApi.create).mock.calls[1][1]).toEqual(vi.mocked(orderCashflowsApi.create).mock.calls[0][1]);
    await waitFor(() => expect(modal).not.toBeVisible());
    const next = await openDraft();
    await clickModalOk(next);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledTimes(3));
    expect(vi.mocked(orderCashflowsApi.create).mock.calls[2][2]).not.toBe(first);
  });

  it("资金收支：退款已并入普通支出，登记为 OTHER 支出明细", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      ...allFormFields(),
      {
        id: 9001, order_type_code: "REFUND", field_key: "receipt", label: "收支凭据",
        field_type: "TEXT", options: [], required: true, is_active: true, sort_order: 99,
        locked: false, is_custom: true, section: "EXTRA", note: null,
      },
    ] as never);
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    expect(within(modal).queryByLabelText("发生日期")).toBeNull();
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("李四"));
    await ui.type(within(modal).getByLabelText("金额"), "500");
    await ui.type(within(modal).getByLabelText("收支备注"), "客户取消");
    await ui.type(await within(modal).findByLabelText("收支凭据"), "凭据1");
    expect(modal.closest(".business-form-layout-2x5")).not.toBeNull();
    expect(within(modal).getByText("支出")).toBeInTheDocument();
    await clickModalOk(modal);
    await waitFor(() =>
      expect(orderCashflowsApi.create).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ direction: "OUT", amount: "500", category: "OTHER", occurred_on: today(), pool_id: expect.any(Number), form_extra: { receipt: "凭据1" } }),
        expect.stringMatching(/^[0-9a-f]{32}$/),
      )
    );
    expect(vi.mocked(orderCashflowsApi.create).mock.calls[0][1]).toMatchObject({ operator_user_ids: [9] });
    expect(vi.mocked(orderCashflowsApi.create).mock.calls[0][1]).not.toHaveProperty("accounting_attribute");
    expect(message.success).toHaveBeenCalledWith("资金收支已登记");
  });

  it("资金收支：提交失败提示错误并关闭 loading", async () => {
    vi.mocked(orderCashflowsApi.create).mockRejectedValue(new Error("create fail"));
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    await ui.type(within(modal).getByLabelText("金额"), "500");
    await ui.type(within(modal).getByLabelText("收支备注"), "客户取消");
    await clickModalOk(modal);
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(expect.stringContaining("create fail")));
  });

  it("资金收支：资金流向可切换为收入并关联订单", async () => {
    await openLedger();
    await openRowMenu("HS-2026-0001", "资金收支");
    const modal = await modalOf(/资金收支 · HS-2026-0001/);
    const direction = within(modal).getByRole("combobox", { name: "资金流向" });
    expect(direction).not.toBeDisabled();
    await ui.click(direction);
    await ui.click(await screen.findByText("收入", { exact: true }));
    await ui.type(within(modal).getByLabelText("金额"), "100");
    await ui.type(within(modal).getByLabelText("收支备注"), "补登记收入");
    await clickModalOk(modal);
    await waitFor(() => expect(orderCashflowsApi.create).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ direction: "IN", amount: "100", category: "OTHER" }),
      expect.stringMatching(/^[0-9a-f]{32}$/),
    ));
    expect(vi.mocked(orderCashflowsApi.create).mock.calls[0][1]).not.toHaveProperty("accounting_attribute");
  });

});
