import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { OverviewTab } from "@/finance/overview/OverviewTab";
import { reportsApi } from "@/shared/api/reports.api";
import type { FinancePageController } from "@/finance/useFinancePageController";

vi.mock("@/shared/api/reports.api", () => ({ reportsApi: { dataCenter: vi.fn() } }));

const ctrl = { pools: [], balances: {}, totalAvailable: "1000.10", totalDeposit: "200.20", fundsLoading: false, fundsReady: true, fundsError: null } as unknown as FinancePageController;

describe("资金总览在途成本", () => {
  it("显示全部当前在库成本", async () => {
    vi.mocked(reportsApi.dataCenter).mockResolvedValueOnce({ in_transit_cost: "1234.50" } as Awaited<ReturnType<typeof reportsApi.dataCenter>>);
    renderLight(<OverviewTab ctrl={ctrl} />, { user: "admin" });
    expect((await screen.findByText("在途成本")).closest(".ui-stat")).toHaveTextContent("1,234.50");
    expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("2,434.80");
    expect(screen.queryByText("现金头寸合计")).not.toBeInTheDocument();
    expect(reportsApi.dataCenter).toHaveBeenCalledWith();
  });

  it("在途成本读取失败时资金总额显示不可用", async () => {
    vi.mocked(reportsApi.dataCenter).mockRejectedValueOnce(new Error("读取失败"));
    renderLight(<OverviewTab ctrl={ctrl} />, { user: "admin" });
    await waitFor(() => expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("不可用"));
  });
});
