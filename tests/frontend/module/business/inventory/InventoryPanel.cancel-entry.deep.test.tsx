import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/useExecutionCache";
import { consignmentListings } from "@/business/shared/operations/consignment-logic";
import { OrderPlatformOffsaleModal } from "@/business/shared/operations/offsale-modal";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { inventoryLedgerResponse } from "@fixtures/api-responses";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";

vi.mock("@/shared/api/cashflows.api");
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

let ui: ReturnType<typeof userEvent.setup>;

const inStockRow = {
  id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1", platform: "安卓",
  status: "WAITING", inventory_status: "IN_STOCK", inventory_type: "RECOVERY", cost_amount: "100.00", buy_date: "2026-10-01",
  created_by: "admin", created_at: "2026-10-01T09:30:00", account_description: "初始描述",
} as unknown as Account;

const soldRow = {
  id: 2, source_order_no: "HS-2026-0002", game_account: "acc-2", platform: "安卓",
  status: "SOLD", inventory_type: "RECOVERY", cost_amount: "200.00", buy_date: "2026-10-02",
  created_by: "admin", created_at: "2026-10-02T09:30:00",
} as unknown as Account;

const sellDetail = {
  account: soldRow,
  orders: [
    { active_consignments: [],
      order_id: 55,
      status: "COMPLETED",
      events: [{ id: 901, event_type: "SELL", amount: "500.00", portion: "PRINCIPAL", occurred_on: "2026-10-05", is_posted: true }],
    },
  ],
} as unknown as AccountExecutionDetail;

const consignmentRow = {
  ...inStockRow,
  source_order_id: 88,
  inventory_type: "CONSIGNMENT",
} as unknown as Account;

const consignmentDetail = {
  account: consignmentRow,
  orders: [{
    order_id: 88,
    order_no: "DG-88",
    order_type: "DG",
    status: "ACTIVE",
    created_at: "2026-10-29T03:54:00",
    trade_date: "2026-10-29",
    active_consignments: [{ event_id: 801, platform: "千寻", price: null, listed_at: "2026-10-29T03:54:00" }],
    events: [{
      id: 801,
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT",
      form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-10-29T03:54" },
    }],
  }],
} as unknown as AccountExecutionDetail;

function activeStockDetail(account: Account): AccountExecutionDetail {
  return {
    account,
    orders: [{
      order_id: account.source_order_id!, order_no: account.source_order_no!, order_type: "HS",
      trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [], operator: "admin",
    }],
    finance_summary: { cashflow_income: "0", rebate_income: "0", total_income: "0", total_expense: "100", net_amount: "-100" },
    detail_view: { execution_rows: [], finance_rows: [], operation_rows: [], lifecycle: {}, parties: [], extras: [], order_notes: "" },
  };
}

function renderInventory(user: string, props: ComponentProps<typeof InventoryPanel> = {}) {
  return renderLight(
    <MemoryRouter initialEntries={["/business/inventory"]}><InventoryPanel {...props} /></MemoryRouter>,
    { user },
  );
}

async function openPanel(rows: Account[], user = "admin") {
  vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse(rows.map((row) => ({
      account: row,
      order: {
        id: row.source_order_id ?? row.id,
        order_no: row.source_order_no ?? `HS-${row.id}`,
        order_type: row.inventory_type === "CONSIGNMENT" ? "DG" : "HS",
        trade_date: "2026-10-15",
        account_id: row.id,
        account_status: "WAITING",
        status: "ACTIVE",
      },
    })), {
      type_counts: { RECOVERY: rows.length },
      game_types: ["王者荣耀"],
      stats: { account_count: rows.length, in_transit_cost: "100.00", over_7d_count: 0, over_30d_count: 0 },
    }) as never);
  renderInventory(user);
  if (!window.matchMedia("(max-width: 640px)").matches) await screen.findByRole("table");
}

function mockMobileViewport() {
  const media = window.matchMedia("(max-width: 640px)");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
  }));
}

function rowOf(id: number): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  const row = rows.find((r) => r.textContent?.includes(`acc-${id}`));
  return row as HTMLElement;
}

async function clickOperation(row: HTMLElement, item: string) {
  if (item === "取消") {
    await ui.click(within(row).getByRole("button", { name: "取消" }));
    return;
  }
  await ui.click(within(row).getByRole("button", { name: "运营" }));
  // 菜单项文本可能与行内按钮/弹窗标题重名，必须限定在 role=menu 内点击
  await ui.click(within(await screen.findByRole("menu")).getByText(item));
}

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async () => []);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  URL.createObjectURL = vi.fn().mockReturnValue("blob:mock");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  seedOptionSets();
  vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
  vi.mocked(installmentsApi.cancel).mockResolvedValue({} as never);
  vi.mocked(ordersApi.postEvent).mockResolvedValue({} as never);
  vi.mocked(ordersApi.inventoryOffsale).mockResolvedValue({ ok: true });
  vi.mocked(ordersApi.executionDetail).mockResolvedValue(sellDetail);
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue([]);
  vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValue({ blob: new Blob(["csv"]), failedDetailCount: 0 });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "info").mockImplementation((() => undefined) as never);
});

describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("业务日期倒序时取消入库选最后登记的买入流水", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [], order_id: 21, order_type: "HS", status: "ACTIVE", events: [
        { id: 32, event_type: "BUY", occurred_on: "2026-01-01", amount: "80.00", cancellable_amount: "80.00", portion: "PRINCIPAL", pool_id: 3, is_posted: true },
        { id: 31, event_type: "BUY", occurred_on: "2026-10-01", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", pool_id: 4, is_posted: true },
      ] }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "A", name: "新买入账户", status: "ACTIVE" }, { id: 4, code: "B", name: "历史买入账户", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("80.00");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("新买入账户", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消入库");
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.objectContaining({ amount: "80.00", pool_id: 3, offset_event_id: 32 }), expect.any(String)));
  });

  it("取消弹窗要求退回金额和收款账户，并按填写值冲销", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", pool_id: 3, is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }, { id: 4, code: "OTHER", name: "其他池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    const cancelRow = (await screen.findByText("acc-1")).closest("tr") as HTMLElement;
    await clickOperation(cancelRow, "取消");

    const modal = await screen.findByRole("dialog");
    const amount = within(modal).getByLabelText("退回金额");
    // 弹窗默认值直接取后端 cancellable_amount（不再由前端按 amount − 已冲销 算）。
    expect((amount as HTMLInputElement).value).toBe("100.00");

    await ui.clear(amount);
    await ui.type(amount, "80");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("其他池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消");
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));
    expect(await within(modal).findByText("退款必须使用原交易的资金账户")).toBeVisible();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.clear(within(modal).getByLabelText("取消原因"));
    await ui.type(within(modal).getByLabelText("取消原因"), "   ");
    expect(within(modal).getByText(/按实际退回金额登记退款/)).toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));
    expect(await within(modal).findByText("请填写取消原因")).toBeInTheDocument();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
    await ui.clear(within(modal).getByLabelText("取消原因"));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消");
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ amount: "80", pool_id: 3, offset_event_id: 31 }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("回收账号全额取消入库后提示退出库存", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    await ui.clear(within(modal).getByLabelText("退回金额"));
    await ui.type(within(modal).getByLabelText("退回金额"), "100");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消入库回归");
    const listCalls = vi.mocked(stocksApi.inventoryLedger).mock.calls.length;
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.objectContaining({ amount: "100", pool_id: 3 }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("入库已取消，账号已退出库存"));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(listCalls + 1));
    await waitFor(() => expect(screen.queryByRole("row", { name: /acc-1/ })).not.toBeInTheDocument());
  });

  it("未售出账号没有买入流水时可零退款取消", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ active_consignments: [], order_id: 21, order_type: "HS", status: "ACTIVE", events: [] }] } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.objectContaining({ amount: "0.00", reason: "取消交易" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.not.objectContaining({ pool_id: expect.anything() }), expect.stringMatching(/^[0-9a-f]{32}$/));
  });

  it("库存取消入库重试复用草稿键与下架时间", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ order_id: 21, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }] } as never);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    vi.mocked(ordersApi.inventoryOffsale).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({ ok: true });
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    expect(await within(modal).findByText(/网络超时/)).toBeInTheDocument();
    await waitFor(() => expect(within(modal).getByRole("button", { name: "确认退款" })).not.toHaveClass("ant-btn-loading"));
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(ordersApi.inventoryOffsale).mock.calls;
    expect(retry).toEqual(first);
    expect(first[2]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("库存取消入库使用退款表单字段并过滤已清空的值", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVREFUND" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "取消凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ] : []);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ active_consignments: [],
      order_id: 21, order_type: "HS", status: "ACTIVE", events: [],
    }] } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.objectContaining({ amount: "0.00", form_extra: { receipt: "凭据A" } }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(orderFormFieldsApi.list).toHaveBeenCalledWith("INVREFUND", true);
  });


});
