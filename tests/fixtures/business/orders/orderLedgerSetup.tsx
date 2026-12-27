import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { OrdersPage } from "@/business/OrdersPage";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { orderCashflowDetails, pageResponse } from "@fixtures/shared/api/api-responses";

export const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<import("@/shared/api/types/installments").Installment[]>>();
export let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

// 详情场景单独请求汇总，列表场景还支持分页附带汇总和分润筛选。
export function setupOrderLedger(mode: "list" | "details") {
  const orders = [
    {
      id: 1,
      order_no: "HS-2026-0001",
      order_type: "HS",
      business_type: "RECOVERY",
      trade_date: "2026-10-01",
      status: "ACTIVE",
      account_business_mode: "SELF",
      account_game_type: "原神",
      account_game_account: "seller-001",
      account_status: "WAITING",
      party_name: "卖家甲",
      party_source: "同行推荐",
      sale_amount: "1234.00",
      last_event_type: "BUY",
      inventory_operator: "入库员",
      inventory_entry_at: "2026-10-01T09:30:00",
      cost_amount: "100.00",
      sale_operator: "售卖员",
      sale_at: "2026-10-17T16:45:00",
      ...(mode === "list" ? { outbound_at: "2026-10-17T16:45:00", operation_operator: "运营员" } : {}),
      in_hand_time: "16天7小时15分",
    },
    { id: 2, order_no: "TH-2026-0002", order_type: "TH", business_type: "PICKUP", trade_date: "2026-10-02", status: "COMPLETED" },
  ];
  const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

  function setupLedgerApi(source: unknown[] = orders) {
    const filterRows = (params?: Parameters<typeof ordersApi.listPage>[0]) => source.filter((row) => {
      const item = row as Record<string, unknown>;
      const keyword = params?.keyword?.trim();
      if (keyword && !Object.values(item).some((value) => typeof value === "string" && value.includes(keyword))) return false;
      if (params?.order_type && item.order_type !== params.order_type) return false;
      if (params?.business_mode && item.business_mode !== params.business_mode) return false;
      if (params?.game_type && item.account_game_type !== params.game_type) return false;
      if (mode === "list" && params?.allocation_status && item.allocation_status !== params.allocation_status) return false;
      if (params?.account_status && item.account_status !== params.account_status) return false;
      return true;
    });

    vi.mocked(ordersApi.listPage).mockImplementation(async (params) => {
      const rows = filterRows(params);
      const offset = params?.offset ?? 0;
      const limit = params?.limit ?? 10;
      const page = pageResponse(rows.slice(offset, offset + limit), { total: rows.length, limit, offset });
      return (mode === "list" && params?.include_summary ? { ...page, summary: summaryFor(params) } : page) as never;
    });
    function summaryFor(params?: Parameters<typeof ordersApi.listPage>[0]) {
      const rows = filterRows(params);
      const facets = filterRows({ ...params, order_type: undefined });
      const countBy = (key: string, source = rows) => source.reduce<Record<string, number>>((counts, row) => {
        const value = (row as Record<string, unknown>)[key];
        if (typeof value === "string") counts[value] = (counts[value] ?? 0) + 1;
        return counts;
      }, {});
      return {
        total_count: rows.length,
        in_progress_count: rows.filter((row) => ["ACTIVE", "INSTALLMENT"].includes(String((row as Record<string, unknown>).status))).length,
        completed_count: rows.filter((row) => (row as Record<string, unknown>).status === "COMPLETED").length,
        cancelled_count: rows.filter((row) => (row as Record<string, unknown>).status === "CANCELLED").length,
        type_total: facets.length,
        status_counts: countBy("status"),
        type_counts: countBy("order_type", facets),
        game_types: [...new Set(rows.map((row) => (row as Record<string, unknown>).account_game_type).filter((value): value is string => typeof value === "string"))],
      } as never;
    }
    vi.mocked(ordersApi.ledgerSummary).mockImplementation(async (params) => summaryFor(params));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    seedOptionSets();
    seedOrderFormFields();
    setupLedgerApi();
    vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails());
    vi.mocked(customersApi.options).mockResolvedValue([]);
    vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
    vi.mocked(orderTypesApi.list).mockResolvedValue(types);
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
    ]);
    installmentListFixture.mockResolvedValue([]);
    vi.mocked(installmentsApi.page).mockImplementation(async ({ limit, offset, sort_desc, ...filters }) => {
      const rows = await installmentListFixture(filters);
      const sorted = [...rows].sort((a, b) => sort_desc ? b.id - a.id : a.id - b.id);
      return pageResponse(sorted.slice(offset, offset + limit), { total: sorted.length, limit, offset });
    });
  });

  return { orders, setupLedgerApi };
}

export async function openLedger(user?: string) {
  renderLight(<OrdersPage />, user ? { user } : undefined);
  await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
  // 全量多 worker 并发时台账加载可能超过 waitFor 默认 1s，显式放宽避免负载型 flake。
  await waitFor(() => expect(screen.getAllByText("HS-2026-0001").length).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
  await waitFor(() => expect(vi.mocked(ordersApi.ledgerSummary)).toHaveBeenCalled());
}
