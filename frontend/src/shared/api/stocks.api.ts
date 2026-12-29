import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { Account, InventoryStats } from "./types/accounts";
import type { Order } from "./types/orders";

export const stocksApi = {
  inventoryLedger: (params: {
    business_mode?: string;
    inventory_type?: string;
    game_type?: string;
    keyword?: string;
    date_from?: string;
    date_to?: string;
    inventory_operator_ids?: number[];
    age_gt_days?: number;
    nonzero_transit_cost?: boolean;
    sort_desc?: boolean;
    limit: number;
    offset: number;
  }, options?: { fresh?: boolean; signal?: AbortSignal }) => api.get<{
    items: Array<{ account: Account; order: Order }>;
    total: number;
    facet_total: number;
    type_counts: Record<string, number>;
    game_types: string[];
    stats: InventoryStats;
  }>("/stocks/inventory/ledger", {
    params: { ...params, include_images: false }, paramsSerializer: { indexes: null }, signal: options?.signal,
    // 首次进入不能把工作台预读的过期库存当作本次查询结果。返回时仍强制核对。
    awaitFresh: true, ...(options?.fresh ? { refreshCache: true } : {}),
  } as CacheAwareRequestConfig).then((r) => r.data),
  inventoryLedgerExport: async (params: {
    business_mode?: string;
    inventory_type?: string;
    game_type?: string;
    keyword?: string;
    date_from?: string;
    date_to?: string;
    inventory_operator_ids?: number[];
    age_gt_days?: number;
    nonzero_transit_cost?: boolean;
    sort_desc?: boolean;
  } & ({ mode: "full" | "visible"; format?: "csv" } | { mode: "full"; format: "xlsx" })): Promise<{ blob: Blob; failedDetailCount: number | null }> => {
    const { format = "csv", ...filters } = params;
    const config: CacheAwareRequestConfig = {
      params: filters,
      paramsSerializer: { indexes: null },
      responseType: "blob",
      bypassCache: true,
      timeout: 120_000,
    };
    const response = await api.get<Blob>(`/stocks/inventory/ledger/export.${format}`, config);
    const rawCount = response.headers["x-inventory-detail-failures"];
    const count = typeof rawCount === "string" && /^\d+$/.test(rawCount) ? Number(rawCount) : rawCount;
    return {
      blob: response.data,
      failedDetailCount: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null,
    };
  },
};
