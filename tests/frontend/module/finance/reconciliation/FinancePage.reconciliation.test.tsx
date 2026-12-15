import { Form } from "antd";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useReconciliationActions } from "@/finance/reconciliation/useReconciliationActions";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { pools, reconciliationRows, ui } from "@fixtures/financePageSetup";
import { FinancePage } from "@/finance/FinancePage";
import { poolsApi } from "@/shared/api/pools.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/deposits.api");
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
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;
vi.mock("@/shared/api/transfers.api");
vi.mock("@/shared/api/studioExpenses.api");

describe("FinancePage：资金对账", () => {
  it.each(["对账", "核销"])("%s提交后离开资金中心，旧操作完成时不再刷新页面", async (action) => {
    const load = vi.fn().mockResolvedValue(undefined);
    if (action === "对账") vi.mocked(reconciliationsApi.create).mockResolvedValueOnce({ auto_matched: true } as never);
    else vi.mocked(reconciliationsApi.resolve).mockResolvedValueOnce({} as never);
    const { result, unmount } = renderHook(() => useReconciliationActions({ write: useAsyncAction(), load, reconciliations: [] }));
    render(<><Form form={result.current.reconciliationForm} /><Form form={result.current.resolveForm} /></>);
    act(() => action === "对账" ? result.current.openReconciliation() : result.current.setResolveTarget({ id: 7 } as never));
    let task!: Promise<void>;
    act(() => {
      task = action === "对账"
        ? result.current.submitReconciliation({ pool_id: 1, reconciled_on: "2026-12-01", statement_balance: "10" }, vi.fn())
        : result.current.resolveReconciliation({ reason: "已核对" });
    });
    expect(action === "对账" ? reconciliationsApi.create : reconciliationsApi.resolve).toHaveBeenCalledTimes(1);
    unmount();
    await task;
    expect(load).not.toHaveBeenCalled();
  });

  it("新增对账带出默认账户", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map((pool) => ({ ...pool, is_default: pool.id === 2 })));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = await screen.findByRole("dialog", { name: "新增资金对账" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("押金池"));
  });
  it("FE-230：对账失败时显示明确空态并禁用新增", async () => {
    vi.mocked(reconciliationRows).mockRejectedValueOnce(new Error("reconciliations down"));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));

    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("资金对账数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增对账/ })).toBeDisabled();
  });

});
