import { beforeEach, vi } from "vitest";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";

export const pendingCashflow = { promise: null as Promise<void> | null };
vi.mock("@/business/shared/order_detail/OrderDetail", () => ({ OrderDetail: ({ contextOrderId, onPartyClick, onCashflowChanged }: { contextOrderId: number; onPartyClick?: (party: { entityType: "customer" | "counterparty"; id: number }) => void; onCashflowChanged?: () => void }) => <div>台账订单详情 {contextOrderId}<button onClick={() => onPartyClick?.({ entityType: "customer", id: 7 })}>客户详情</button><button onClick={() => onPartyClick?.({ entityType: "counterparty", id: 8 })}>合作方详情</button><button onClick={() => void pendingCashflow.promise?.then(() => onCashflowChanged?.())}>提交资金明细</button></div> }));
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/proofChecks.api");
vi.mock("@/shared/api/workbench.api");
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
vi.mock("@/shared/api/stocks.api");

export function pendingProfitNotice(createdAt?: string) {
  return {
    id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7",
    entity_type: "order", entity_id: "HS7", read_at: null,
    ...(createdAt ? { created_at: createdAt } : {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(proofChecksApi.markRead).mockResolvedValue("2026-12-31T17:50:00");
  vi.mocked(proofChecksApi.list).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOrderFormFields();
  vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary());
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.syncReminders).mockResolvedValue({ created: 0 });
  vi.mocked(notificationsApi.profitDetails).mockResolvedValue([]);
  vi.mocked(notificationsApi.markReadBatch).mockImplementation(async (ids) => ({ read_ids: ids, read_at: "2026-11-21T10:00:00", next_read_id: null }));
});
