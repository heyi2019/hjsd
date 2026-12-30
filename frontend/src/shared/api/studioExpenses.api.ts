import { api } from "./client";
import type { Cashflow } from "./types/finance";

export type StudioRange = { from_date: string; to_date: string };
export type StudioCategoryAmounts = { category: string; direction: "IN" | "OUT"; current: string; previous: string; change: string };
export type StudioComparison = { current: StudioRange; previous: StudioRange; items: StudioCategoryAmounts[] };

export const studioExpensesApi = {
  comparison: () => api.get<StudioComparison>("/cashflows/studio-comparison").then(r => r.data),
  /** 工作室收支明细与汇总由服务端按统一口径一次返回。 */
  summary: (params?: {
    pool_ids?: string;
    occurred_from?: string;
    occurred_to?: string;
    category?: string;
    effective_direction?: "IN" | "OUT";
    sort_desc?: boolean;
    limit?: number;
    offset?: number;
  }) =>
    api
      .get<{
        items: Cashflow[];
        income: string;
        expense: string;
        net: string;
        count: number;
        count_in?: number;
        count_out?: number;
      }>("/cashflows/studio-summary", { params, withXSRFToken: false })
      .then((r) => r.data),
};
