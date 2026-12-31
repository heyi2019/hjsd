import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { employeesApi } from "@/shared/api/org.api";
import { useRef } from "react";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { selectDifferentDay } from "@fixtures/shared/ui/selectDifferentDay";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import { groupOperationEvents, OrderDetail } from "@/business/shared/order_detail/OrderDetail";
import { OrderDetailOperationSection } from "@/business/shared/order_detail/OrderDetailOperationSection";
import { OrderDetailExecutionSection } from "@/business/shared/order_detail/OrderDetailExecutionSection";
import { OrderDetailMoneyInput } from "@/business/shared/order_detail/OrderDetailMoneyInput";
import { findCurrentSaleEvent } from "@/business/shared/order_detail/delivery/OrderDetailDeliverySection";
import { buildCustomerOptions, getPartySelectionDelta, groupCustomerIdsByRole, mergePartySearch } from "@/business/shared/order_detail/parties/party-selection";
import type { OrderDetailMeta } from "@/business/shared/order_detail/OrderDetail.shared";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderCashflowDetails, optionSetList } from "@fixtures/shared/api/api-responses";
import { renderApp, renderLight } from "@fixtures/shared/render";
import { Descriptions } from "antd";
import { OrderDetailDescriptions } from "@/business/shared/order_detail/OrderDetailDescriptions";
import { EditableProfileField } from "@/business/shared/order_detail/profile/OrderDetailProfileInput";
import { OrderDetailProfileSection } from "@/business/shared/order_detail/profile/OrderDetailProfileSection";
import { DeliverySubSection } from "@/business/shared/order_detail/delivery/OrderDetailDeliveryFields";

const account = {
  id: 1,
  game_account: "acc-1",
  inventory_type: "RECOVERY",
  status: "WAITING",
  created_by: "admin",
  created_at: "2026-10-01T09:30:00",
  account_description: "高段位账号",
  account_images: [],
  has_secondary: false,
  cost_amount: "100.00",
} as unknown as Account;

const emptyMeta: OrderDetailMeta = {
  listedPlatform: "-", listedAt: "-", listedOperator: "-",
  unlistedPlatform: "-", unlistedAt: "-", unlistedOperator: "-",
  descriptionAt: "-", descriptionOperator: "-", imagesAt: "-", imagesOperator: "-",
  accountDescription: "-", orderParties: null, orderExtras: [],
};

afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  // OrderDetail 编辑态会按 scope 异步加载字段配置。测试不关心配置接口本身，
  // 固定为空响应并主动等待一次微任务，避免异步清理状态落在测试 act 之外。
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue(orderCashflowDetails());
  vi.spyOn(orderFormFieldsApi, "list").mockResolvedValue([]);
  vi.spyOn(orderFormFieldsApi, "listSectionLabels").mockResolvedValue({});
  vi.spyOn(optionSetsApi, "list").mockResolvedValue(optionSetList());
  vi.spyOn(gameTypesApi, "list").mockResolvedValue([]);
  vi.spyOn(customersApi, "options").mockResolvedValue([]);
  vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
});

async function settleFieldConfig() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("OrderDetail", () => {
  it("没有入库操作人时可以确认关联默认操作人", async () => {
    const onOrderExtraChange = vi.fn();
    renderLight(<OrderDetailExecutionSection editing rows={[{ key: "buy", orderId: 1, category: "INBOUND", action: "回收入库", occurredAt: "2026-10-15T10:20:00", operator: "-", amount: "0", note: "", platform: "-", operatorUserIds: [] }]}
      employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }]} operatorUsername="admin" onOrderExtraChange={onOrderExtraChange} />);
    await userEvent.click(screen.getByRole("button", { name: "关联当前操作人" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(1, "business_responsible_ids", [1]);
  });

  it("编辑订单时允许清空选填的入库操作人", async () => {
    const onOrderExtraChange = vi.fn();
    renderLight(<OrderDetailExecutionSection editing rows={[{ key: "buy", orderId: 1, category: "INBOUND", action: "回收入库", occurredAt: "2026-10-15T10:20:00", operator: "管理员", amount: "0", note: "", platform: "-", operatorUserIds: [1] }]}
      employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }]} operatorUsername="admin" onOrderExtraChange={onOrderExtraChange} />);
    const select = screen.getByRole("combobox", { name: "编辑执行操作人 回收入库" }).closest(".ant-select")!;
    const remove = select.querySelector(".ant-select-selection-item-remove")!;
    fireEvent.mouseDown(remove);
    fireEvent.click(remove);
    expect(onOrderExtraChange).toHaveBeenCalledWith(1, "business_responsible_ids", []);
  });

  it("已停用的游戏账号字段为空时仍可在编辑态补录", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{ id: 901, order_type_code: "HS", field_key: "game_account", label: "游戏账号", field_type: "TEXT", required: false, is_active: false, locked: true, is_custom: false, sort_order: 1, section: "ACCOUNT_PRODUCT" }] as never);
    const original = { ...account, game_account: "" };
    const detail = { account: original, orders: [{ order_id: 1, order_no: "HS0001", order_type: "HS" }] } as unknown as AccountExecutionDetail;
    const props = { meta: { ...emptyMeta, sourceOrderNo: "HS0001" }, detail, editing: true, onProfileChange: vi.fn() };
    const view = renderLight(<OrderDetailProfileSection {...props} account={original} />);
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("HS", true));
    await settleFieldConfig();
    const input = screen.getByLabelText("编辑游戏账号 / 产品");
    view.rerender(<OrderDetailProfileSection {...props} account={{ ...original, game_account: "a" }} />);
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue("a");
  });

  it("已停用的手机号绑定人为空时仍可在编辑态补录", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{ id: 902, order_type_code: "HS", field_key: "bound_phone_owner", label: "手机号绑定人", field_type: "TEXT", required: false, is_active: false, locked: true, is_custom: false, sort_order: 1, section: "DELIVER" }] as never);
    const props = { title: "买号交付", orderType: "HS", direction: "BUY" as const, hasSale: false, editing: true, onExtraChange: vi.fn() };
    const view = renderLight(<DeliverySubSection {...props} account={account} />);
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("HS", true));
    await settleFieldConfig();
    const input = screen.getByLabelText("编辑手机号绑定人");
    const draft = { order_id: 1, occurred_at: "", note: "", form_extra: { bound_phone_owner: "林" } };
    view.rerender(<DeliverySubSection {...props} account={account} draft={draft} />);
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue("林");
  });

  it("详情字段随容器宽度调整列数，且保留字段内容", () => {
    let width = 600;
    let resize = () => {};
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width } as DOMRect));
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const { container } = renderLight(<OrderDetailDescriptions columns={4}>
      {["账号", "密码", "渠道", "操作人"].map((name) => <Descriptions.Item key={name} label={name}>{name}值</Descriptions.Item>)}
    </OrderDetailDescriptions>);
    const firstRow = () => container.querySelector(".ant-descriptions-row")!;
    expect(firstRow().children).toHaveLength(4);
    expect(screen.getByText("密码值")).toBeInTheDocument();
    width = 1200;
    act(() => resize());
    expect(firstRow().children).toHaveLength(8);
    width = 400;
    act(() => resize());
    expect(firstRow().children).toHaveLength(2);
    expect(screen.getByText("密码值")).toBeInTheDocument();
  });
  it("卖号交付使用后端指定的售出事件", () => {
    const order = { latest_sale_event_id: 1, events: [{ id: 1, event_type: "SELL" }, { id: 2, event_type: "SELL" }] };
    expect(findCurrentSaleEvent(order as never)?.id).toBe(1);
    expect(findCurrentSaleEvent({ ...order, latest_sale_event_id: null } as never)).toBeUndefined();
  });
  it("参与方初始选择按角色去重并保留每个角色首次出现顺序", () => {
    const customers = [
      { id: 2, role: "SELLER" }, { id: 1, role: "BUYER" }, { id: 1, role: "SELLER" },
      { id: 2, role: "SELLER" }, { id: 2, role: "BUYER" }, { id: 1, role: "BUYER" },
    ];
    expect(groupCustomerIdsByRole(customers)).toEqual({ SELLER: [2, 1], BUYER: [1, 2] });
    expect(groupCustomerIdsByRole([])).toEqual({});
  });

  it("参与方选择增删保留原顺序且不重复扫描", () => {
    expect(getPartySelectionDelta([1, 1, 2], [2, 3, 3])).toEqual({ added: [3, 3], removed: [1, 1] });
    let reads = 0;
    const counted = (start: number) => new Proxy(Array.from({ length: 200 }, (_, i) => start + i), {
      get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads += 1; return Reflect.get(target, key, receiver); },
    });
    expect(getPartySelectionDelta(counted(0), counted(100)).added).toHaveLength(100);
    expect(reads).toBeLessThanOrEqual(1000);
  });
  it("参与方候选按首条去重并保持现有客户的显示顺序", () => {
    expect(buildCustomerOptions([{ id: 1, display_name: "原客户" }, { id: 1, display_name: "重复" }, { id: 2, display_name: "旧名" }],
      [{ id: 2, customer_no: "C2", display_name: "新名" }])).toEqual([{ value: 1, label: "原客户" }, { value: 2, label: "C2 · 新名" }]);
  });

  it("搜索结果保留已选客户，同时避免批量交叉扫描", () => {
    let reads = 0;
    const current = Array.from({ length: 200 }, (_, i) => ({ id: i, customer_no: `C${i}`, display_name: `旧${i}` }));
    const rows = Array.from({ length: 200 }, (_, i) => ({ get id() { reads += 1; return i + 100; }, customer_no: `C${i + 100}`, display_name: `新${i + 100}` }));
    const result = mergePartySearch(current, rows, new Set(current.map((item) => item.id)));
    expect(result.length).toBe(300);
    expect(result[0].id).toBe(0);
    expect(result[100].id).toBe(100);
    expect(reads).toBeLessThanOrEqual(400);
  });
  it("详情编辑金额超过后端整数位数上限时在字段旁提示", () => {
    const { rerender } = renderLight(<OrderDetailMoneyInput label="金额" value="10000000000000000.00" onChange={vi.fn()} />);
    expect(screen.getByLabelText("金额")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("金额整数部分最多16位")).toBeInTheDocument();
    rerender(<OrderDetailMoneyInput label="金额" value="9999999999999999.99" onChange={vi.fn()} />);
    expect(screen.getByLabelText("金额")).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("金额整数部分最多16位")).not.toBeInTheDocument();
    rerender(<OrderDetailMoneyInput label="金额" value="00000000000000001.00" onChange={vi.fn()} />);
    expect(screen.getByLabelText("金额")).toHaveAttribute("aria-invalid", "false");
  });
  it.each([
    ["INBOUND", "提号入库", "BUY"], ["OUTBOUND", "账号售出", "SELL"],
    ["OPERATING", "买号交付", "DELIVER"], ["OPERATING", "取消", "CANCEL"],
  ] as const)("%s %s 选日期后直接保存保留新日期和原时分", async (category, action, eventType) => {
    const onEventEdit = vi.fn();
    const event = { id: 73, event_type: eventType, occurred_at: "2026-12-01T16:31:00", amount: "11520.00", cashflows: [] } as never;
    renderLight(<>
      <OrderDetailExecutionSection editing employees={[]} onEventEdit={onEventEdit} rows={[{
        key: "buy", orderId: 73, category, action, occurredAt: "2026-12-01 16:31",
        operator: "三三", amount: "11520.00", note: "提号", platform: "-", event,
      }]} />
      <button>保存修改</button>
    </>);
    await userEvent.click(screen.getByLabelText(`编辑执行时间 ${action}`));
    await userEvent.click(await screen.findByTitle("2026-12-06"));
    await userEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(onEventEdit).toHaveBeenCalledWith(event, { occurred_at: "2026-12-06T16:31:00" });
  });

  it.each([
    ["consignment", "上架平台"], ["unlist", "下架平台"], ["description", "描述"], ["images", "作图"],
  ])("运营信息的%s日期直接保存", async (key, action) => {
    const edit = vi.fn();
    const event = { id: 12, occurred_at: "2026-12-01T16:31:00" } as never;
    renderLight(<><OrderDetailOperationSection meta={emptyMeta} editing onEventEdit={edit}
      operationEvents={{ [key]: [event] }} /><button>保存修改</button></>);
    const selected = await selectDifferentDay(`编辑${action}时间`);
    await userEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(edit).toHaveBeenCalledWith(event, { occurred_at: selected + ":00" });
  });

  it("清空执行金额时在字段旁提示", () => {
    const event = { id: 7, event_type: "BUY", amount: "100.00", cashflows: [{}] } as never;
    renderLight(<OrderDetailExecutionSection editing employees={[]} rows={[{ key: "event-7", orderId: 1, category: "INBOUND", action: "入库", occurredAt: "-", operator: "-", amount: "100.00", note: "-", platform: "-", event }]} eventDrafts={{ 7: { id: 7, amount: "", expected_amount: "100.00" } as never }} />);
    expect(screen.getByLabelText("编辑执行金额 入库")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("请输入金额")).toBeInTheDocument();
  });

  it("保存中暂停编辑，避免保存完成后丢失后续输入", async () => {
    const { rerender } = renderLight(<OrderDetail row={account} loading={false} editing={account} saving />);
    const channel = await screen.findByRole("combobox", { name: "编辑渠道区服" });
    expect(channel).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    rerender(<OrderDetail row={account} loading={false} editing={account} saving={false} />);
    expect(screen.getByRole("combobox", { name: "编辑渠道区服" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeEnabled();
  });

  it("运营事件分组只读取一遍并按时间倒序保留同时间先后", () => {
    let reads = 0;
    const events = Array.from({ length: 100 }, (_, index) => ({
      id: index, get event_type() { reads += 1; return "OPERATE"; },
      operation_type: index % 2 ? "UNLIST" : "CONSIGNMENT", occurred_at: index < 4 ? "2026-01-01" : "2026-02-01",
    })) as never;
    const groups = groupOperationEvents(events);
    expect(groups.consignment.slice(-2).map((event) => event.id)).toEqual([0, 2]);
    expect(groups.unlist.slice(-2).map((event) => event.id)).toEqual([1, 3]);
    expect(reads).toBeLessThanOrEqual(200);
  });

  it("编辑草稿重渲染时复用运营记录，详情快照变化时更新", async () => {
    let reads = 0;
    const operation = { key: "consignment", action: "上架平台", get content() { reads += 1; return "平台甲"; }, occurred_at: null, operator: "-", event_id: null };
    const detail = { account, orders: [{ active_consignments: [], order_id: 1, order_no: "HS1", order_type: "HS", events: [] }],
      detail_view: { operation_rows: [operation], execution_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const { rerender } = renderLight(<OrderDetail row={account} detail={detail} contextOrderId={1} loading={false} editing={account} orderDrafts={{}} />);
    await settleFieldConfig();
    const initialReads = reads;
    expect(initialReads).toBeGreaterThan(0);
    await act(async () => { rerender(<OrderDetail row={account} detail={detail} contextOrderId={1} loading={false} editing={account} orderDrafts={{ 1: { order_id: 1, note: "更改", occurred_at: "", form_extra: {} } }} />); });
    expect(reads).toBe(initialReads);
    const nextDetail = { ...detail, detail_view: { ...detail.detail_view, operation_rows: [{ ...operation, content: "平台乙" }] } };
    await act(async () => { rerender(<OrderDetail row={account} detail={nextDetail} contextOrderId={1} loading={false} />); });
    expect(screen.getByText("平台乙")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /订单附件/ })).not.toBeInTheDocument();
  });
  it("加载中没有明细时显示加载状态", async () => {
    renderLight(<OrderDetail row={account} loading />);
    expect(screen.getByRole("status", { name: "正在加载订单详情…" })).toHaveTextContent("正在加载订单详情…");
    await settleFieldConfig();
  });



  it.each([false, true])("无密码权限时隐藏残留密码及复制入口，手机模式 %s", async (mobile) => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    const row = { ...account, game_password: "stale-password" };
    renderLight(<OrderDetail row={row} detail={{ account: row, orders: [] } as unknown as AccountExecutionDetail} loading={false} />, { user: "operator" });
    await settleFieldConfig();
    expect(screen.queryByText(row.game_password)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /复制账号密码|显示账号密码/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /复制游戏账号/ })).toBeEnabled();
  });

  it("详情态展示账号密码明文并支持复制", async () => {
    const accountWithPassword = { ...account, game_password: "secret-password", game_type: "原神" } as unknown as Account;
    renderLight(<OrderDetail row={accountWithPassword} detail={{ orders: [] } as unknown as AccountExecutionDetail} loading={false} />);
    const panel = document.querySelector(".order-detail") as HTMLElement;
    expect(within(panel).getByText("secret-password")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "复制账号密码" })).toBeInTheDocument();
    await settleFieldConfig();
  });

  it("手机只读操作明细首次展开才挂载表格，收起保留表格，编辑直接展开", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const view = renderLight(<OrderDetailExecutionSection rows={[]} employees={[]} />, { user: "admin" });
    const summary = () => screen.getByText("操作明细", { selector: "summary" });
    const table = () => view.container.querySelector(".inventory-execution-table");
    expect(summary().closest("details")).not.toHaveAttribute("open");
    expect(table()).toBeNull();
    await userEvent.click(summary());
    await waitFor(() => expect(table()).toBeVisible());
    const first = table();
    await userEvent.click(summary());
    expect(summary().closest("details")).not.toHaveAttribute("open");
    expect(table()).toBe(first);
    view.rerender(<OrderDetailExecutionSection editing rows={[]} employees={[]} />);
    expect(summary().closest("details")).toHaveAttribute("open");
    expect(table()).toBeVisible();
  });

  it("手机订单弹窗展开交付或资金时才读取员工，两个分区共用一次读取", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const employees = vi.spyOn(employeesApi, "list").mockResolvedValue([]);
    vi.spyOn(ordersApi, "ledgerRow").mockResolvedValue({ id: 1 } as never);
    vi.spyOn(ordersApi, "executionDetail").mockResolvedValue({
      account, orders: [{ order_id: 1, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15",
        status: "ACTIVE", events: [], active_consignments: [], operator: "何一" }],
      detail_view: { execution_rows: [], operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "", parties: [], extras: [] },
      finance_summary: { cashflow_income: "0", rebate_income: "0", total_income: "0", total_expense: "0", net_amount: "0" },
    });
    function Launcher() {
      const dialog = useRef<OrderDetailHandle>(null);
      return <><button onClick={() => dialog.current?.open(1)}>打开订单</button>
        <OrderDetailLauncher ref={dialog} onChanged={() => {}} /></>;
    }
    renderLight(<Launcher />, { user: "admin" });
    fireEvent.click(screen.getByText("打开订单"));
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerRow).toHaveBeenCalledTimes(1);
    const section = (name: string) => screen.findByText(name, { selector: "summary" });
    await userEvent.click(await section("运营信息"));
    await settleFieldConfig();
    expect(employees).not.toHaveBeenCalled();
    await userEvent.click(await section("交付信息"));
    await waitFor(() => expect(employees).toHaveBeenCalledTimes(1));
    await userEvent.click(await section("资金明细"));
    await waitFor(() => expect(orderCashflowsApi.listDetails).toHaveBeenCalledTimes(1));
    expect(employees).toHaveBeenCalledTimes(1);
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerRow).toHaveBeenCalledTimes(1);
  });

  it("手机详情默认收起六个分区，首次展开资金才读取，同单保留选择，切单恢复默认", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const row = { ...account, game_type: "王者荣耀", game_password: "mobile-pass", camp_account: "68213579" };
    const view = (id: number) => <OrderDetail row={row} contextOrderId={id} loading={false} detail={{
      account: row,
      orders: [{ order_id: id, order_no: `HS000${id}`, order_type: "HS", trade_date: "2026-10-15",
        status: "ACTIVE", events: [], active_consignments: [], operator: "何一" }],
      detail_view: { execution_rows: [], operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "", parties: [], extras: [] },
      finance_summary: { cashflow_income: "0", rebate_income: "0", total_income: "0", total_expense: "0", net_amount: "0" },
    }} />;
    const allocations = vi.spyOn(profitAllocationApi, "allocations").mockResolvedValue({
      order_profit: "100", profit_rule: "profit_allocation_rule_02",
      items: [{ id: 5, order_id: 1, user_id: null, effective_rate: "35", allocation_rate: "0", allocation_amount: "35" }],
    } as never);
    const { rerender } = renderLight(view(1), { user: "admin" });
    const section = (name: string) => screen.getByText(name, { selector: "summary" });
    const expectDefaults = () => {
      expect(screen.getByRole("button", { name: "收起资料" })).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText("68213579")).toBeVisible();
      for (const title of ["交付信息", "运营信息", "资金明细", "参与方信息", "分润信息", "操作明细"]) {
        expect(section(title).closest("details")).not.toHaveAttribute("open");
      }
    };
    await settleFieldConfig();
    expectDefaults();
    expect(allocations).not.toHaveBeenCalled();
    await userEvent.click(section("分润信息"));
    expect(await screen.findByText("35.00%")).toBeVisible();
    expect(screen.getByText("¥35.00")).toHaveClass("ui-money");
    expect(screen.getByRole("columnheader", { name: "分润对象" })).toBeVisible();
    expect(allocations).toHaveBeenCalledWith(1);
    expect(orderCashflowsApi.listDetails).not.toHaveBeenCalled();
    await userEvent.click(section("资金明细"));
    await waitFor(() => expect(orderCashflowsApi.listDetails).toHaveBeenCalledTimes(1));
    await userEvent.click(section("资金明细"));
    await userEvent.click(section("资金明细"));
    expect(orderCashflowsApi.listDetails).toHaveBeenCalledTimes(1);
    expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(1, "all");
    expect(screen.queryByText(row.game_password)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制账号密码" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "显示账号密码" }));
    expect(screen.getByText(row.game_password)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "隐藏账号密码" }));
    expect(screen.queryByText(row.game_password)).not.toBeInTheDocument();

    await userEvent.click(section("运营信息"));
    await userEvent.click(section("操作明细"));
    await userEvent.click(screen.getByRole("button", { name: "收起资料" }));
    allocations.mockRejectedValueOnce(new Error("临时故障"));
    rerender(view(1));
    await settleFieldConfig();
    expect(await screen.findByText(/当前显示上次分润数据/)).toBeVisible();
    expect(screen.getByText("¥35.00")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(allocations).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(/当前显示上次分润数据/)).not.toBeInTheDocument();
    expect(section("操作明细").closest("details")).toHaveAttribute("open");
    expect(section("运营信息").closest("details")).toHaveAttribute("open");
    expect(section("资金明细").closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "更多资料" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("68213579")).not.toBeInTheDocument();
    expect(screen.getByText("acc-1")).toBeVisible();
    vi.spyOn(ordersApi, "proofFiles").mockResolvedValue([{ id: 88, file_name: "业务凭证-1.png" }, { id: 89, file_name: "业务凭证-2.mp4" }]);
    const read = vi.spyOn(ordersApi, "proofDownload").mockResolvedValue(new Blob(["image"], { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "查看业务凭证" }));
    expect(await screen.findByText("下载业务凭证-1.png")).toBeVisible();
    expect(screen.getByText("播放业务凭证-2.mp4")).toBeVisible();
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("预览业务凭证-1.png"));
    await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toBeVisible());
    expect(read).toHaveBeenCalledWith(88);
    fireEvent.click(document.querySelector(".ant-image-preview-img")!);
    expect(document.querySelector(".ant-image-preview-img")).toBeNull();

    rerender(view(2));
    await settleFieldConfig();
    expectDefaults();
  });

  it("编辑账号密码时默认隐藏并允许切换显示", async () => {
    const onChange = vi.fn();
    renderLight(<EditableProfileField field={{ key: "password", fallback: "账号密码", value: "secret" }} account={{ game_password: "secret" } as Account} gameTypes={[]} gameTypesUnavailable={false} onChange={onChange} />);
    const input = screen.getByLabelText("编辑账号密码");
    expect(input).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: "显示账号密码" }));
    expect(input).toHaveAttribute("type", "text");
    fireEvent.change(input, { target: { value: "changed" } });
    expect(onChange).toHaveBeenCalledWith({ game_password: "changed" });
  });

  it("参与方按角色与名称展示，并可打开客户中心卡片", async () => {
    const onPartyClick = vi.fn();
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 1,
        order_no: "HS0001",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        customers: [
          { id: 7, display_name: "买家A", role: "BUYER" },
          { id: 8, display_name: "卖家B", role: "SELLER" },
        ],
        counterparties: [{ id: 11, display_name: "平台A", role: "PLATFORM" }],
        events: [],
      }],
      detail_view: {
        operation_rows: [],
        execution_rows: [],
        finance_rows: [],
        lifecycle: {},
        order_notes: "-",
        parties: [
          { id: 7, display_name: "买家A", role: "BUYER", entity_type: "customer" },
          { id: 8, display_name: "卖家B", role: "SELLER", entity_type: "customer" },
          { id: 11, display_name: "平台A", role: "PLATFORM", entity_type: "counterparty" },
        ],
        extras: [],
      },
    } as unknown as AccountExecutionDetail;

    renderLight(<OrderDetail row={account} detail={detail} loading={false} onPartyClick={onPartyClick} />);

    const buyer = screen.getByRole("link", { name: "客户（买家）：买家A" });
    expect(screen.getByRole("link", { name: "客户（卖家）：卖家B" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "合作方（平台）：平台A" })).toBeInTheDocument();
    fireEvent.click(buyer);
    expect(onPartyClick).toHaveBeenCalledWith({ id: 7, display_name: "买家A", role: "BUYER", entity_type: "customer", entityType: "customer" });
    await settleFieldConfig();
  });

  it("展开详情按基础/执行/资金分区，并保留信息表与四个运营动作", async () => {
    renderLight(<OrderDetail row={account} detail={{ orders: [] } as unknown as AccountExecutionDetail} loading={false} />);
    const panel = document.querySelector(".order-detail") as HTMLElement;
    // 已移除的冗余分组不应再出现
    expect(within(panel).queryByText("登记与流转信息")).toBeNull();
    expect(within(panel).queryByText("其他补充信息")).toBeNull();
    expect(within(panel).queryByText("主订单信息")).toBeNull();
    expect(within(panel).getByText("运营信息")).toBeInTheDocument();
    expect(within(panel).getByText("上架平台")).toBeInTheDocument();
    expect(within(panel).getByText("下架平台")).toBeInTheDocument();
    expect(panel.querySelector(".order-detail__meta")).toBeTruthy();
    expect(panel.querySelector(".order-detail__section--execution")).toBeTruthy();
    expect(panel.querySelector(".order-detail__section--finance")).toBeTruthy();
    expect(within(panel).getByText("暂无资金明细")).toBeInTheDocument();

    expect(panel.querySelector(".order-detail__meta-table")).toBeTruthy();
    const accountTable = panel.querySelector(".order-detail__section--profile .order-detail__meta-table");
    expect(within(panel).getByText("账号资料")).toBeInTheDocument();
    expect(accountTable?.querySelectorAll("tbody > tr").length).toBeGreaterThan(0);

    const operationSection = panel.querySelector(".order-detail__section--operation") as HTMLElement;
    expect(within(operationSection).getByText("上架平台")).toBeInTheDocument();
    expect(within(operationSection).getByText("下架平台")).toBeInTheDocument();
    expect(within(operationSection).getByText("描述")).toBeInTheDocument();
    expect(within(operationSection).getByText("作图")).toBeInTheDocument();
    expect(within(operationSection).queryByText("当前运营状态")).toBeNull();
    await settleFieldConfig();
  });

  it.each([
    ["HS", "回收操作人"],
    ["TH", "提号操作人"],
    ["DG", "代挂操作人"],
  ])("%s 账号资料展示本单%s，不混入交付或其他订单人员", async (orderType, label) => {
    const detail = {
      account,
      orders: [
        { active_consignments: [], order_id: 2, order_no: "HS0002", order_type: "HS", operator: "其他订单人员", events: [] },
        { active_consignments: [],
          order_id: 1,
          order_no: `${orderType}0001`,
          order_type: orderType,
          operator: "何一、何二",
          operator_user_ids: [1, 2],
          extra_values: { business_responsible_ids: [1, 2], delivery_responsible_ids: [3] },
          latest_sale_event_id: 1,
          events: [{ id: 1, event_type: "SELL", operator: "售出人员" }],
        },
      ],
      detail_view: { operation_rows: [], execution_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={1} loading={false} />);
    await settleFieldConfig();

    const profile = document.querySelector(".order-detail__section--profile") as HTMLElement;
    expect(within(profile).getByText(label)).toBeInTheDocument();
    expect(within(profile).getByText("何一、何二")).toBeInTheDocument();
    expect(within(profile).queryByText("售出人员")).toBeNull();
    expect(within(profile).queryByText("其他订单人员")).toBeNull();
  });

  it("编辑详情时缺失的操作人统一默认当前员工", async () => {
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 1,
        order_no: "HS0001",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        extra_values: { delivery_responsible_ids: [] },
        events: [
          {
            id: 1,
            event_no: "EV0001",
            event_type: "BUY",
            amount: "100.00",
            occurred_at: "2026-10-15T10:20:00",
            operator_user_ids: [],
            note: "回收登记",
          },
          {
            id: 2,
            event_no: "EV0002",
            event_type: "OPERATE",
            operation_type: "CONSIGNMENT",
            occurred_at: "2026-10-15T10:21:00",
            form_extra: { consignment_platforms: ["千寻"] },
            operator_user_ids: [],
            amount: "0.00",
            note: "寄售上架：千寻",
          },
        ],
        rebates: [],
      }],
      detail_view: {
        operation_rows: [{ key: "consignment", action: "上架平台", content: "千寻", occurred_at: "2026-10-15T10:21:00", operator: "-", event_id: 2 }],
        execution_rows: [{ key: "buy", order_id: 1, category: "INBOUND", action: "回收入库", occurred_at: "2026-10-15T10:20:00", amount: "100.00", operator: "-", operator_user_ids: [], note: "回收登记", platform: "-", event_id: 1 }],
        finance_rows: [{ key: "CF0001", flow_no: "CF0001", type: "回收成本", direction: "支出", amount: "100.00", occurred_at: "2026-10-15T10:20:00", pool_name: "经营荷包", note: "回收登记", operator: "-", operator_user_ids: [] }],
        lifecycle: {},
        order_notes: "-",
        parties: [],
        extras: [],
      },
      finance_summary: { total_expense: "100.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(<OrderDetail row={account} detail={detail} loading={false} editing={account} employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }]} />);
    await settleFieldConfig();

    expect(screen.getByRole("combobox", { name: "编辑执行操作人 回收入库" }).closest(".ant-select")?.textContent).toContain("管理员");
    expect(screen.getByRole("combobox", { name: "编辑上架平台操作人" }).closest(".ant-select")?.textContent).toContain("管理员");
    expect(screen.getByRole("combobox", { name: "编辑交付操作人" }).closest(".ant-select")?.textContent).toContain("管理员");
  });

  it("入库执行行沿用建单业务操作人并支持多选编辑", async () => {
    const onOrderExtraChange = vi.fn();
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 1,
        order_no: "HS0001",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        extra_values: { business_responsible_ids: [7] },
        events: [],
        rebates: [],
      }],
      detail_view: {
        operation_rows: [],
        execution_rows: [{
          key: "inventory-entry",
          order_id: 1,
          category: "INBOUND",
          action: "回收入库",
          occurred_at: "2026-10-15T10:19:00",
          amount: null,
          operator: "张三",
          operator_user_ids: [7],
          note: "-",
          platform: "-",
        }],
        finance_rows: [],
        lifecycle: {},
        order_notes: "-",
        parties: [],
        extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(
      <OrderDetail
        row={account}
        detail={detail}
        loading={false}
        editing={account}
        employees={[
          { id: 7, username: "zhangsan", display_name: "张三", is_active: true },
          { id: 8, username: "lisi", display_name: "李四", is_active: true },
        ]}
        onOrderExtraChange={onOrderExtraChange}
      />,
    );
    await settleFieldConfig();

    const operator = screen.getByRole("combobox", { name: "编辑执行操作人 回收入库" });
    expect(operator.closest(".inventory-edit-operator")).toBeTruthy();
    await userEvent.click(operator);
    await userEvent.click(await screen.findByText("李四", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(1, "business_responsible_ids", [7, 8]);
  });

  it("有买入事件时编辑入库操作人仍更新建单业务操作人", async () => {
    const onOrderExtraChange = vi.fn();
    const onEventEdit = vi.fn();
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 1,
        order_no: "HS0001",
        order_type: "HS",
        operator: "张三",
        extra_values: { business_responsible_ids: [7] },
        events: [{ id: 1, event_type: "BUY", operator_user_ids: [8] }],
      }],
      detail_view: {
        operation_rows: [],
        execution_rows: [{ key: "buy", order_id: 1, category: "INBOUND", action: "回收入库", operator: "张三", operator_user_ids: [7], event_id: 1 }],
        finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={1} loading={false} editing={account}
      employees={[
        { id: 7, username: "zhangsan", display_name: "张三", is_active: true },
        { id: 8, username: "lisi", display_name: "李四", is_active: true },
      ]} onOrderExtraChange={onOrderExtraChange} onEventEdit={onEventEdit} />);
    await settleFieldConfig();

    const operator = screen.getByRole("combobox", { name: "编辑执行操作人 回收入库" });
    expect(operator.closest(".ant-select")).toHaveTextContent("张三");
    await userEvent.click(operator);
    await userEvent.click(await screen.findByText("李四", { selector: ".ant-select-item-option-content" }));
    expect(onOrderExtraChange).toHaveBeenCalledWith(1, "business_responsible_ids", [7, 8]);
    expect(onEventEdit).not.toHaveBeenCalled();
  });

  it("编辑入库操作人时账号资料同步展示未保存的人员", async () => {
    const detail = {
      orders: [{ active_consignments: [], order_id: 1, order_no: "HS0001", order_type: "HS", operator: "张三", operator_user_ids: [7], events: [] }],
      detail_view: { operation_rows: [], execution_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={1} loading={false} editing={account}
      employees={[
        { id: 7, username: "zhangsan", display_name: "张三", is_active: true },
        { id: 8, username: "lisi", display_name: "李四", is_active: true },
      ]}
      orderDrafts={{ 1: { order_id: 1, occurred_at: "", note: "", form_extra: { business_responsible_ids: [7, 8] } } }} />);
    await settleFieldConfig();

    const profile = document.querySelector(".order-detail__section--profile") as HTMLElement;
    expect(within(profile).getByText("张三、李四")).toBeInTheDocument();
  });

  it("编辑态账号输入与运营动作字段都绑定可编辑状态", async () => {
    const detail = {
      account: { ...account, game_account: "原账号" },
      orders: [{ active_consignments: [],
        order_id: 21,
        order_no: "DG0021",
        order_type: "DG",
        created_at: "2026-10-15T10:19:00",
        events: [{
          id: 2101,
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          occurred_at: "2026-10-15T10:20:00",
          form_extra: { consignment_platforms: ["千寻"] },
          operator_user_ids: [7],
          amount: "0.00",
          note: "寄售上架：千寻",
        }, {
          id: 2102,
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          occurred_at: "2026-10-16T11:20:00",
          form_extra: { consignment_platforms: ["盼之"], consignment_price: 88 },
          operator_user_ids: [7],
          amount: "0.00",
          note: "寄售上架：盼之",
        }],
        rebates: [],
      }],
      detail_view: {
        operation_rows: [{
          key: "consignment",
          action: "上架平台",
          content: "千寻",
          occurred_at: "2026-10-15T10:20:00",
          operator: "张三",
          event_id: 2102,
        }, { key: "unlist", action: "下架平台", content: "-", occurred_at: null, operator: "-", event_id: null },
        { key: "description", action: "描述", content: "-", occurred_at: null, operator: "-", event_id: null },
        { key: "images", action: "作图", content: "-", occurred_at: null, operator: "-", event_id: null }],
        finance_rows: [],
        execution_rows: [],
        lifecycle: { sold_at: null, removed_at: null },
        order_notes: "-",
        parties: [],
        extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    const onProfileChange = vi.fn();
    const onAddOperationRow = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} loading={false} editing={account} onProfileChange={onProfileChange} onAddOperationRow={onAddOperationRow} employees={[{ id: 7, username: "zhangsan", display_name: "张三", is_active: true }]} />);
    await settleFieldConfig();

    const accountInput = screen.getByLabelText("编辑游戏账号 / 产品") as HTMLInputElement;
    fireEvent.change(accountInput, { target: { value: "新账号" } });
    expect(onProfileChange).toHaveBeenCalledWith({ game_account: "新账号" });
    expect(screen.getByRole("combobox", { name: "编辑上架平台" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "编辑上架平台 2" })).toBeInTheDocument();
    // MoneyInput 已改为文本输入（Input），不再是带「元」后缀的 InputNumber。
    expect(screen.getByRole("textbox", { name: "编辑寄售价格" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "编辑上架平台操作人" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "编辑下架平台" })).toBeInTheDocument();
    expect(screen.getByLabelText("编辑上架平台时间")).toBeInTheDocument();
    expect(screen.getByLabelText("编辑下架平台时间")).toBeInTheDocument();
    expect(screen.getByLabelText("编辑描述时间")).toBeInTheDocument();
    expect(screen.getByLabelText("编辑作图时间")).toBeInTheDocument();
    expect(screen.getByLabelText("上传作图")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+ 添加上架行" }));
    expect(onAddOperationRow).toHaveBeenCalledWith("CONSIGNMENT");
  });

  it("已售出账号编辑运营时不可添加上架行，也不能借空白首行上架", async () => {
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={{ ...account, status: "SOLD" }} editing />);
    await settleFieldConfig();
    expect(screen.queryByRole("button", { name: "+ 添加上架行" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "编辑上架平台" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("编辑上架平台时间")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ 添加下架行" })).toBeInTheDocument();
  });

  it("新增上架行按动作分组插入，并且可以删除新增行", async () => {
    const onRemoveOperationRow = vi.fn();
    const detail = {
      orders: [{ active_consignments: [], order_id: 1, order_no: "DG0001", order_type: "DG", created_at: "2026-10-15T10:19:00", events: [], rebates: [] }],
      detail_view: {
        operation_rows: [
          { key: "consignment", action: "上架平台", content: "千寻", occurred_at: null, operator: "-", event_id: null },
          { key: "unlist", action: "下架平台", content: "-", occurred_at: null, operator: "-", event_id: null },
          { key: "description", action: "描述", content: "-", occurred_at: null, operator: "-", event_id: null },
          { key: "images", action: "作图", content: "-", occurred_at: null, operator: "-", event_id: null },
        ],
        finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;
    const operationDrafts = {
      "new:consignment:1": { operation_type: "CONSIGNMENT" as const, occurred_at: "", form_extra: {} },
      "new:unlist:2": { operation_type: "UNLIST" as const, occurred_at: "", form_extra: {} },
    };
    renderApp(
      <OrderDetail
        row={account}
        detail={detail}
        loading={false}
        editing={account}
        operationDrafts={operationDrafts}
        onRemoveOperationRow={onRemoveOperationRow}
      />,
    );
    await settleFieldConfig();

    const operationRows = Array.from(document.querySelectorAll(".order-operation-table tbody tr"));
    expect(operationRows.slice(1).map((row) => row.textContent?.trim().slice(0, 4))).toEqual(["上架平台", "上架平台", "下架平台", "下架平台", "描述", "作图上传"]);
    await fireEvent.click(screen.getByRole("button", { name: "删除新增上架平台" }));
    expect(onRemoveOperationRow).toHaveBeenCalledWith("new:consignment:1");
    await fireEvent.click(screen.getByRole("button", { name: "删除新增下架平台" }));
    expect(onRemoveOperationRow).toHaveBeenCalledWith("new:unlist:2");
  });

  it("编辑态账号与交付补充资料可以修改并写入对应草稿", async () => {
    vi.spyOn(orderFormFieldsApi, "list").mockImplementation(async (scope) => {
      if (scope === "DG") {
        return [
          { id: 901, order_type_code: "DG", field_key: "account_tag", label: "账号标签", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT", note: null },
          { id: 902, order_type_code: "DG", field_key: "delivery_note", label: "交付备注", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "DELIVER", note: null },
        ];
      }
      return [];
    });
    const detail = {
      account: { ...account, extra_values: { account_tag: "旧标签" } },
      orders: [{ active_consignments: [], order_id: 31, order_no: "DG0031", order_type: "DG", created_at: "2026-10-15T10:19:00", extra_values: { delivery_note: "旧交付备注" }, events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [{ key: "delivery_note", label: "交付备注", value: "旧交付备注", section: "DELIVER" }] },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;
    const onProfileChange = vi.fn();
    const onOrderExtraChange = vi.fn();
    renderApp(<OrderDetail row={{ ...account, extra_values: { account_tag: "旧标签" } } as Account} detail={detail} contextOrderId={31} loading={false} editing={{ ...account, extra_values: { account_tag: "旧标签" } } as Account} onProfileChange={onProfileChange} onOrderExtraChange={onOrderExtraChange} employees={[]} />);
    await settleFieldConfig();

    await waitFor(() => expect(screen.getByDisplayValue("旧标签")).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue("旧标签"), { target: { value: "新标签" } });
    expect(onProfileChange).toHaveBeenCalledWith({ extra_values: { account_tag: "新标签" } });
    const delivery = screen.getByDisplayValue("旧交付备注");
    fireEvent.change(delivery, { target: { value: "新交付备注" } });
    expect(onOrderExtraChange).toHaveBeenCalledWith(31, "delivery_note", "新交付备注");
  });

  it("编辑态交付字段以账号草稿为唯一来源，不回退到旧订单快照", async () => {
    const detail = {
      account: { ...account, bound_phone: "新手机号" },
      orders: [{ active_consignments: [],
        order_id: 33,
        order_no: "HS0033",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        extra_values: { bound_phone: "旧手机号", bound_phone_owner: "旧绑定人" },
        events: [],
      }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(<OrderDetail row={{ ...account, bound_phone: "新手机号" } as Account} detail={detail} loading={false} editing={{ ...account, bound_phone: "新手机号" } as Account} employees={[]} />);
    await settleFieldConfig();

    expect(screen.getByLabelText("编辑换绑手机号")).toHaveValue("新手机号");
    expect(screen.getByLabelText("编辑手机号绑定人")).toHaveValue("");
  });

  it.each([false, true])("订单编辑直接调整买入和初始费用，手机模式 %s", async (mobile) => {
    if (mobile && !("scrollIntoView" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
      onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); });
    }
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    const buy = { id: 1, flow_no: "ZC00427", pool_id: 1, pool_name: "经营账户", kind: "OTHER" as const, rebate_id: null, note: "买入", direction: "OUT",
      amount: "360.00", created_at: "2026-12-04T18:59:00", operator_user_ids: [], operator: "何一" };
    const fee = { ...buy, id: 2, flow_no: "ZC00428", note: "", amount: "15.00", amount_only: true, editable_details: true };
    const linked = ["INSTALLMENT_PAYMENT", "REFUND", "CANCEL", "DEPOSIT_HOLD", "DEPOSIT_RELEASE"].map((category, i) => ({
      ...fee, editable_details: i === 0, id: i + 3, flow_no: "FLOW" + i, category, direction: i === 0 || i === 4 ? "IN" : "OUT",
      operator_user_ids: i === 0 ? [1] : [],
    }));
    const restricted = { ...buy, id: 8, flow_no: "ZC00439", note: "受限买入" };
    vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([buy, fee, ...linked, restricted]));
    const event = { id: 7, event_type: "BUY", amount: buy.amount, is_posted: true, cashflows: [buy], can_edit_funding: true };
    const restrictedEvent = { ...event, id: 8, cashflows: [restricted], can_edit_funding: false };
    const detail = { orders: [{ active_consignments: [], order_id: 36, order_no: "HS0036", order_type: "HS", status: "INSTALLMENT", rebates: [{ amount: "5" }], events: [event, restrictedEvent] }],
      detail_view: { operation_rows: [], execution_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] } } as unknown as AccountExecutionDetail;
    const onOrderEdit = vi.fn();
    const onEventEdit = vi.fn();
    renderLight(<OrderDetail row={account} detail={detail} contextOrderId={36} loading={false} editing={account}
      h5EditFooter={mobile} onOrderEdit={onOrderEdit} onEventEdit={onEventEdit} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("编辑金额 ZC00427"), { target: { value: "350" } });
    expect(screen.getByRole("combobox", { name: "编辑资金账户 ZC00427" })).toBeInTheDocument();
    expect(screen.queryByLabelText("编辑资金账户 ZC00439")).toBeNull();
    expect(screen.queryByLabelText("编辑金额 ZC00439")).toBeNull();
    expect(screen.queryByLabelText("编辑创建时间 ZC00439")).toBeNull();
    fireEvent.change(screen.getByLabelText("编辑金额 ZC00428"), { target: { value: "18.50" } });
    for (const original of linked) {
      expect(screen.queryByLabelText("编辑资金账户 " + original.flow_no)).toBeNull();
      const input = screen.getByLabelText("编辑金额 " + original.flow_no);
      fireEvent.change(input, { target: { value: "12.34" } });
      expect(onOrderEdit).toHaveBeenCalledWith(36, {
        manualCashflows: { [original.flow_no]: { original, changes: { amount: "12.34" } } },
      });
      expect(Boolean(screen.queryByLabelText("编辑创建时间 " + original.flow_no))).toBe(original.editable_details);
    }
    const receipt = screen.getByRole("combobox", { name: "编辑操作人 FLOW0" }).closest(".ant-select")!;
    const beforeClear = onOrderEdit.mock.calls.length;
    await userEvent.click(receipt.querySelector(".ant-select-selection-item-remove")!);
    expect(onOrderEdit).toHaveBeenCalledTimes(beforeClear);
    for (const original of [buy, fee, linked[0]]) {
      expect(screen.getByLabelText("编辑收支备注 " + original.flow_no)).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "编辑操作人 " + original.flow_no })).toBeInTheDocument();
    }
    expect(onEventEdit).toHaveBeenCalledWith(event, { amount: "350" });
    expect(onOrderEdit).toHaveBeenCalledWith(36, { manualCashflows: { ZC00428: { original: fee, changes: { amount: "18.50" } } } });
  });

  it("编辑订单时资金明细可单独保存，保留其他编辑内容", async () => {
    const row = { id: 36, flow_no: "CF0036", kind: "MANUAL" as const, rebate_id: null, note: "旧备注", direction: "OUT", amount: "100.00", created_at: "2026-10-15T10:20:00", operator_user_ids: [1], operator: "管理员" };
    vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([row], { count_out: 1, total_out: "100.00" }));
    const update = vi.spyOn(orderCashflowsApi, "updateDetail").mockResolvedValue({ ...row, amount: "88.50" });
    const changed = vi.fn();
    const detail = { orders: [{ active_consignments: [], order_id: 36, order_no: "HS0036", order_type: "HS", events: [] }], detail_view: { operation_rows: [], execution_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] } } as unknown as AccountExecutionDetail;
    renderLight(<OrderDetail row={account} detail={detail} contextOrderId={36} loading={false} editing={account} onCashflowChanged={changed} employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }]} />, { user: "admin" });
    const financeRow = (await screen.findByText("旧备注")).closest("tr")!;
    await userEvent.click(within(financeRow).getByRole("button", { name: "编辑" }));
    expect(within(financeRow).getByLabelText("编辑创建时间")).toHaveValue("2026-10-15 10:20");
    expect(within(financeRow).getByRole("combobox", { name: "编辑操作人" })).toBeInTheDocument();
    const amount = within(financeRow).getByLabelText("编辑金额");
    await userEvent.clear(amount);
    await userEvent.type(amount, "88.50");
    const createdAt = await selectDifferentDay("编辑创建时间");
    await userEvent.click(within(financeRow).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(36, 36, expect.objectContaining({ amount: "88.50", created_at: createdAt + ":00" })));
    expect(changed).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "保存修改" })).toBeInTheDocument();
  });

  it("没有事件记录时操作明细备注仍可编辑", async () => {
    const detail = {
      account,
      orders: [{ active_consignments: [], order_id: 34, order_no: "DG0034", order_type: "DG", created_at: "2026-10-15T10:19:00", operator: "admin", events: [] }],
      detail_view: {
        operation_rows: [],
        execution_rows: [
          { key: "audit-1", order_id: 34, category: "PROFILE", action: "修改备注", occurred_at: "2026-10-16T10:19:00", operator: "admin", note: "备注：甲 → 乙", platform: "-" },
          { key: "34-inventory-entry", order_id: 34, category: "INBOUND", action: "代挂入库", occurred_at: "2026-10-15T10:19:00", amount: "-", operator: "admin", note: "-", platform: "-" }],
        finance_rows: [],
        lifecycle: {},
        order_notes: "-",
        parties: [],
        extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;
    const onOrderEdit = vi.fn();

    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={34} loading={false} editing={account} onOrderEdit={onOrderEdit} employees={[]} />);
    await settleFieldConfig();

    expect(screen.getByText("备注：甲 → 乙")).toBeInTheDocument();
    expect(screen.queryByLabelText("编辑执行时间 修改备注")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("编辑执行备注 修改备注")).not.toBeInTheDocument();
    const note = screen.getByLabelText("编辑执行备注 代挂入库");
    fireEvent.change(note, { target: { value: "补充入库说明" } });
    expect(onOrderEdit).toHaveBeenCalledWith(34, { note: "补充入库说明" });
  });

  it("没有运营事件时描述和作图内容仍可编辑", async () => {
    const detail = {
      account: { ...account, account_description: "旧描述", account_images: [] },
      orders: [{ active_consignments: [], order_id: 35, order_no: "DG0035", order_type: "DG", created_at: "2026-10-15T10:19:00", events: [] }],
      detail_view: {
        operation_rows: [
          { key: "consignment", action: "上架平台", content: "-", occurred_at: null, operator: "-", event_id: null },
          { key: "unlist", action: "下架平台", content: "-", occurred_at: null, operator: "-", event_id: null },
          { key: "description", action: "描述", content: "旧描述", occurred_at: null, operator: "-", event_id: null },
          { key: "images", action: "作图", content: "-", occurred_at: null, operator: "-", event_id: null },
        ],
        execution_rows: [],
        finance_rows: [],
        lifecycle: {},
        order_notes: "-",
        parties: [],
        extras: [],
      },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;
    const onProfileChange = vi.fn();

    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={35} loading={false} editing={{ ...account, account_description: "旧描述", account_images: [] }} onProfileChange={onProfileChange} employees={[]} />);
    await settleFieldConfig();

    const description = screen.getByLabelText("编辑运营描述");
    fireEvent.change(description, { target: { value: "新描述" } });
    expect(onProfileChange).toHaveBeenCalledWith({ account_description: "新描述" });
    expect(screen.getByLabelText("上传作图")).toBeInTheDocument();
  });

  it("售出动作登记在来源订单时仍展示卖号交付", async () => {
    const detail = {
      account,
      orders: [{ active_consignments: [],
        order_id: 32,
        order_no: "HS0032",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        latest_sale_event_id: 3202,
        events: [
          { id: 3201, event_type: "BUY", amount: "100.00", occurred_at: "2026-10-15T10:20:00" },
          { id: 3202, event_type: "SELL", amount: "200.00", occurred_at: "2026-10-15T11:20:00" },
        ],
      }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "100.00", total_income: "200.00" },
    } as unknown as AccountExecutionDetail;

    renderApp(<OrderDetail row={account} detail={detail} loading={false} editing={account} employees={[]} />);
    await settleFieldConfig();

    const deliverySection = document.querySelector(".order-detail__section--delivery") as HTMLElement;
    expect(within(deliverySection).getByText("买号交付")).toBeInTheDocument();
    expect(within(deliverySection).getByText("卖号交付")).toBeInTheDocument();
  });

  it("游戏资料加载失败时暂停游戏和渠道选择，重试成功后恢复", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let resolveRetry!: (items: Awaited<ReturnType<typeof gameTypesApi.list>>) => void;
    vi.mocked(gameTypesApi.list).mockRejectedValueOnce(new Error("游戏资料加载失败"))
      .mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve; }));
    renderApp(<OrderDetail row={account} detail={{ orders: [] } as unknown as AccountExecutionDetail} loading={false} editing={account} employees={[]} />);
    await settleFieldConfig();
    const game = await screen.findByRole("combobox", { name: "编辑游戏 / 产品类型" });
    const channel = screen.getByRole("combobox", { name: "编辑渠道区服" });
    await screen.findByText("游戏资料加载失败");
    expect(game).toBeDisabled();
    expect(channel).toBeDisabled();
    expect(screen.getByLabelText("编辑游戏账号 / 产品")).toBeEnabled();
    const profile = document.querySelector(".order-detail__section--profile") as HTMLElement;
    await user.click(within(profile).getByRole("button", { name: "重新加载" }));
    expect(game).toBeDisabled();
    await act(async () => { resolveRetry([]); });
    expect(game).toBeEnabled();
    expect(channel).toBeEnabled();
  });

  it("编辑旧订单时已归档渠道仍显示原名称", async () => {
    const oldAccount = { ...account, source_order_no: "HS0001", game_type: "game_01", channel_region: "channel_13" } as Account;
    const detail = { orders: [{ active_consignments: [], order_id: 1, order_no: "HS0001", order_type: "HS", game_type_snapshot: "game_01", channel_region_snapshot: "channel_13", game_type_label: "王者荣耀", channel_region_label: "旧渠道", events: [] }] } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={oldAccount} detail={detail} loading={false} editing={oldAccount} employees={[]} />);
    await settleFieldConfig();
    const selector = await screen.findByRole("combobox", { name: "编辑渠道区服" });
    expect(selector.closest(".ant-select")).toHaveTextContent("旧渠道");
  });

  it("账号资料变更后不再显示其他编码的历史名称", async () => {
    const changed = { ...account, source_order_no: "HS0001", game_type: "NEW_GAME", channel_region: "NEW_REGION" } as Account;
    const detail = { orders: [{ active_consignments: [], order_id: 1, order_no: "HS0001", order_type: "HS", game_type_snapshot: "OLD_GAME", channel_region_snapshot: "OLD_REGION", game_type_label: "原游戏", channel_region_label: "原渠道", events: [] }] } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={changed} detail={detail} loading={false} employees={[]} />);
    await settleFieldConfig();
    const profile = document.querySelector(".order-detail__section--profile") as HTMLElement;
    expect(within(profile).getByText("NEW_GAME")).toBeInTheDocument();
    expect(within(profile).getByText("NEW_REGION")).toBeInTheDocument();
    expect(within(profile).queryByText("原游戏")).toBeNull();
    expect(within(profile).queryByText("原渠道")).toBeNull();
  });

  it("编辑态钱包实名可以下拉选择实名状态", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onProfileChange = vi.fn();
    const accountWithWalletRealname = { ...account, wallet_realname: "N" } as unknown as Account;

    renderApp(
      <OrderDetail
        row={accountWithWalletRealname}
        detail={{ orders: [] } as unknown as AccountExecutionDetail}
        loading={false}
        editing={accountWithWalletRealname}
        onProfileChange={onProfileChange}
        employees={[]}
      />,
    );
    await settleFieldConfig();

    const profile = document.querySelector(".order-detail__section--profile") as HTMLElement;
    const walletRealname = within(profile).getByRole("combobox", { name: "编辑钱包实名" });
    await user.click(walletRealname);
    await user.click(await screen.findByText("已注销", { selector: ".ant-select-item-option-content" }));

    expect(onProfileChange).toHaveBeenCalledWith({ wallet_realname: "Y" });
  });



  it("无寄售平台的初始代挂单只显示未登记的运营动作", async () => {
    const consignmentAccount = { ...account, inventory_type: "CONSIGNMENT" } as unknown as Account;
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 129,
        order_no: "DG-FE129-BASE",
        order_type: "DG",
        status: "ACTIVE",
        created_at: "2026-11-02T10:00:00",
        trade_date: "2026-11-02",
        events: [],
        extra_values: {},
      }],
    } as unknown as AccountExecutionDetail;

    renderLight(<OrderDetail row={consignmentAccount} detail={detail} loading={false} />);

    const operation = document.querySelector(".order-detail__section--operation") as HTMLElement;
    expect(within(operation).getByText("上架平台")).toBeInTheDocument();
    expect(within(operation).queryByText("寄售中")).toBeNull();
    await settleFieldConfig();
  });

  it("明确平台的代挂动作在运营信息中展示平台", async () => {
    const consignmentAccount = { ...account, inventory_type: "CONSIGNMENT" } as unknown as Account;
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 130,
        order_no: "DG-FE129-LISTED",
        order_type: "DG",
        status: "ACTIVE",
        created_at: "2026-11-02T10:00:00",
        trade_date: "2026-11-02",
        events: [{
          id: 1301,
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          form_extra: { consignment_platforms: ["盼之"], listed_at: "2026-11-02T10:05" },
        }],
      }],
      detail_view: {
        operation_rows: [{ key: "consignment", action: "上架平台", content: "盼之", occurred_at: "2026-11-02T10:05", operator: "admin", event_id: 1301 }, { key: "unlist", action: "下架平台", content: "-", occurred_at: null, operator: "-", event_id: null }, { key: "description", action: "描述", content: "-", occurred_at: null, operator: "-", event_id: null }, { key: "images", action: "作图", content: "-", occurred_at: null, operator: "-", event_id: null }],
        execution_rows: [],
        finance_rows: [],
        lifecycle: {},
        order_notes: "-",
        parties: [],
        extras: [],
      },
    } as unknown as AccountExecutionDetail;

    renderLight(<OrderDetail row={consignmentAccount} detail={detail} loading={false} />);

    const operation = document.querySelector(".order-detail__section--operation") as HTMLElement;
    expect(within(operation).getByText("盼之")).toBeInTheDocument();
    expect(within(operation).queryByText("寄售中")).toBeNull();
    await settleFieldConfig();
  });
});

// —— 原 OrderDetailImageGallery.test.tsx ——
// 同属订单详情编辑链路，合并后保留图片替换/追加边界，同时减少一次 jsdom+React 启动。
describe("OrderDetailImageGallery", () => {
  it("相同版本的二次和实名图片共用缩略图，打开原图仍读取对应字段", async () => {
    const load = vi.spyOn(ordersApi, "executionImage").mockResolvedValueOnce("data:image/jpeg;base64,thumb")
      .mockResolvedValue("data:image/png;base64,original");
    const row = { ...account, secondary_images: ["deferred-image:v1"], wallet_realname_images: ["deferred-image:v1"] };
    const detail = { account: row, image_previews: true, image_versions: { secondary_images: ["v1"], wallet_realname_images: ["v1"] },
      orders: [{ active_consignments: [], order_id: 35, order_no: "HS-35", order_type: "HS", events: [] }] } as unknown as AccountExecutionDetail;
    renderLight(<OrderDetail row={row} detail={detail} contextOrderId={35} loading={false} />, { user: "admin" });
    expect(await screen.findByAltText("二次图片 1")).toHaveAttribute("src", "data:image/jpeg;base64,thumb");
    const wallet = await screen.findByAltText("钱包实名图片 1");
    expect(wallet).toHaveAttribute("src", "data:image/jpeg;base64,thumb");
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(35, "secondary_images", 0, "v1", true);
    fireEvent.click(wallet);
    await waitFor(() => expect(load).toHaveBeenCalledWith(35, "wallet_realname_images", 0, "v1"));
    await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toHaveAttribute("src", "data:image/png;base64,original"));
  });

  it("订单详情放大时携带图片版本读取对应原图", async () => {
    const load = vi.spyOn(ordersApi, "executionImage").mockResolvedValue("data:image/png;base64,original");
    const previewAccount = { ...account, secondary_images: ["data:image/jpeg;base64,thumbnail"] };
    const detail = { account: previewAccount, image_previews: true, image_versions: { secondary_images: ["version-1"] },
      orders: [{ active_consignments: [], order_id: 35, order_no: "HS-35", order_type: "HS", events: [] }] } as unknown as AccountExecutionDetail;
    renderLight(<OrderDetail row={previewAccount} detail={detail} contextOrderId={35} loading={false} />, { user: "admin" });
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByAltText("二次图片 1"));
    await waitFor(() => expect(load).toHaveBeenCalledWith(35, "secondary_images", 0, "version-1"));
    await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toHaveAttribute("src", "data:image/png;base64,original"));
  });

});
