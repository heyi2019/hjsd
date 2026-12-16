import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { orderCashflowDetails, inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";

export let ui: ReturnType<typeof userEvent.setup>;

export const inStockRow = {
  id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1", platform: "安卓",
  status: "WAITING", inventory_status: "IN_STOCK", inventory_type: "RECOVERY", cost_amount: "100.00", buy_date: "2026-10-01",
  created_by: "admin", created_at: "2026-10-01T09:30:00", account_description: "初始描述",
} as unknown as Account;

export const soldRow = {
  id: 2, source_order_no: "HS-2026-0002", game_account: "acc-2", platform: "安卓",
  status: "SOLD", inventory_type: "RECOVERY", cost_amount: "200.00", buy_date: "2026-10-02",
  created_by: "admin", created_at: "2026-10-02T09:30:00",
} as unknown as Account;

export const sellDetail = {
  account: soldRow,
  orders: [
    { active_consignments: [],
      order_id: 55,
      status: "COMPLETED",
      events: [{ id: 901, event_type: "SELL", amount: "500.00", portion: "PRINCIPAL", occurred_on: "2026-10-05", is_posted: true }],
    },
  ],
} as unknown as AccountExecutionDetail;

export const consignmentRow = {
  ...inStockRow,
  source_order_id: 88,
  inventory_type: "CONSIGNMENT",
} as unknown as Account;

export const consignmentDetail = {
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

export function activeStockDetail(account: Account): AccountExecutionDetail {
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

export function renderInventory(user: string, props: ComponentProps<typeof InventoryPanel> = {}) {
  return renderLight(
    <MemoryRouter initialEntries={["/business/inventory"]}><InventoryPanel {...props} /></MemoryRouter>,
    { user },
  );
}

export async function openPanel(rows: Account[], user = "admin", useAct = false) {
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
  if (useAct) await act(async () => { renderInventory(user); });
  else renderInventory(user);
  if (!window.matchMedia("(max-width: 640px)").matches) await screen.findByRole("table");
}

export function mockH5Viewport() {
  const media = window.matchMedia("(max-width: 640px)");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
  }));
}

export function rowOf(id: number): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  const row = rows.find((r) => r.textContent?.includes(`acc-${id}`));
  return row as HTMLElement;
}

export async function clickOperation(row: HTMLElement, item: string) {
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
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue(orderCashflowDetails());
  vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValue({ blob: new Blob(["csv"]), failedDetailCount: 0 });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "info").mockImplementation((() => undefined) as never);
});
