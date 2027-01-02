import { setupFinancePage, pools, reconciliationRows, ui } from "@fixtures/finance/financePageSetup";
import * as poolChoices from "@/finance/shared/poolOptions";
import { Form } from "antd";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useReconciliationActions } from "@/finance/reconciliation/useReconciliationActions";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { FinancePage } from "@/finance/FinancePage";
import { poolsApi } from "@/shared/api/pools.api";
import { today } from "@/shared/lib/format";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";

setupFinancePage("standard");

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/attachments.api", () => ({ attachmentsApi: { proofs: async () => [] } }));
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/counterparties.api");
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
  it("仅标准对账入口提前核对，切换路由后不复用旧账户结果", async () => {
    const { prepareAccountCheckEntry, readAccountCheck, readReconciliationPage } = await import("@/finance/reconciliation/accountCheckEntry");
    const columns = await import("@/shared/lib/lists/listColumns");
    const defaults = vi.spyOn(columns, "readListDefaults").mockResolvedValue({ pageSize: 20, sortDesc: true });
    const original = window.location.href;
    const state = window.history.state;
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValue({
      start: "2026-11-21", end: "2026-12-20", as_of: "2026-12-15", items: [],
    });
    try {
      window.history.replaceState(null, "", "#/funds?tab=reconciliations&record=1");
      expect(prepareAccountCheckEntry()).toBeUndefined();
      expect(reconciliationsApi.internalCheck).not.toHaveBeenCalled();
      expect(reconciliationsApi.page).not.toHaveBeenCalled();
      window.history.replaceState(null, "", "#/funds?tab=reconciliations");
      prepareAccountCheckEntry();
      expect(reconciliationsApi.internalCheck).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledWith({ limit: 20, offset: 0 }));
      await readReconciliationPage({ limit: 20, offset: 0 });
      expect(reconciliationsApi.page).toHaveBeenCalledTimes(1);
      await readAccountCheck();
      expect(reconciliationsApi.internalCheck).toHaveBeenCalledTimes(1);
      prepareAccountCheckEntry();
      await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledTimes(2));
      await readReconciliationPage({ limit: 10, offset: 0, state: "open" });
      expect(reconciliationsApi.page).toHaveBeenLastCalledWith({ limit: 10, offset: 0, state: "open" });
      window.history.replaceState({ key: "other" }, "", "#/funds?tab=reconciliations");
      await readAccountCheck();
      expect(reconciliationsApi.internalCheck).toHaveBeenCalledTimes(3);
    } finally {
      defaults.mockRestore();
      window.history.replaceState(state, "", original);
    }
  });

  function useMobileViewport() {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
  }

  it("手机对账显示更正后的有效余额和差异，展开动作明细才能更正", async () => {
    useMobileViewport();
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 71, pool_id: 1, account_label: "原账户", reconciled_on: "2026-12-02", status: "RESOLVED",
      adjust_balance: true, system_balance: "1000.00", statement_balance: "980.00", difference: "-20.00",
      effective_balance: "990.00", effective_difference: "-10.00", reason: "首次实盘",
      corrections: [{ id: 81, statement_balance: "990.00", operator: "财务", created_at: "2026-12-03", reason: "复核" }],
      operation_operators: [
        { operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-12-02T12:10:00" },
        { operation_key: "CALIBRATE", operator_user_ids: [2], occurred_at: "2026-12-02T16:30:00" },
      ],
    }]);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const record = (await screen.findByText("原账户", {}, { timeout: 10000 })).closest(".h5-record") as HTMLElement;
    const row = within(record);
    expect(record).toHaveTextContent("经营主池（原账户）");
    expect(record).toHaveTextContent("已校准");
    expect(record).toHaveTextContent("差异-¥10.00");
    expect(row.queryByRole("button", { name: "更正余额" })).toBeNull();
    await ui.click(row.getByRole("button", { name: "展开详情" }));
    expect(record).toHaveTextContent("账面余额990.00");
    expect(row.getByText(/更正记录/)).toBeVisible();
    const history = row.getByRole("table", { name: "动作明细" });
    expect(history).toHaveTextContent("创建");
    expect(history).toHaveTextContent("2026-12-02 16:30");
    expect(history).toHaveTextContent("财务");
    expect(row.queryByRole("button", { name: /核销|转为校准/ })).toBeNull();
    await ui.click(row.getByRole("button", { name: "更正余额" }));
    expect(await screen.findByRole("dialog", { name: "更正校准余额" })).toBeVisible();
  });

  it("手机对账按后台配置隐藏金额、操作人和写入入口，保留零差额的划转异常", async () => {
    useMobileViewport();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "RECONCILIATIONS", label: "资金对账",
      columns: ["difference", "operation_operators", "operator", "actions"].map((key, sort_order) =>
        ({ key, label: key, sort_order, is_visible: false, locked: false })),
    }]);
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 1, pool_id: 1, account_label: "历史账户", reconciled_on: "2026-12-03", status: "OPEN",
      system_balance: "800.00", statement_balance: "719.80", difference: "-80.20", operator: "登记人甲",
      operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-12-03" }],
    }]);
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValue({
      start: "2026-11-21", end: "2026-12-20", as_of: "2026-12-15", items: [{
        pool_id: 1, pool_name: "经营主池", opening: "801", inflow: "0", outflow: "0", transfer_in: "0",
        transfer_out: "1", adjustment: "0", calculated_balance: "800", system_balance: "800",
        difference: "0", flow_count: 1, matched: false, invalid_transfer_flows: ["ZC00123"],
      }],
    });
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const record = (await screen.findByText("历史账户", {}, { timeout: 10000 })).closest(".h5-record") as HTMLElement;
    await ui.click(within(record).getByRole("button", { name: "展开详情" }));
    expect(record).not.toHaveTextContent(/80\.20|登记人甲|动作明细/);
    expect(within(record).queryByRole("button", { name: /转为校准|核销/ })).toBeNull();
    expect(screen.getByText("2026-11-21 至 2026-12-15")).toBeVisible();
    expect(screen.getByText("¥800.00")).toBeVisible();
    await ui.click(screen.getByText("需核查"));
    expect(await screen.findByText("划转配对异常：")).toBeVisible();
    expect(screen.getByRole("button", { name: "ZC00123" })).toBeVisible();
  });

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
        ? result.current.submitReconciliation({ pool_id: 1, reconciled_on: "2026-12-01", statement_balance: "10", expected_system_balance: "10" }, vi.fn())
        : result.current.resolveReconciliation({ reason: "已核对" });
    });
    expect(action === "对账" ? reconciliationsApi.create : reconciliationsApi.resolve).toHaveBeenCalledTimes(1);
    unmount();
    await task;
    expect(load).not.toHaveBeenCalled();
  });

  it("对账弹窗懒加载期间不提前写入未挂载的表单", () => {
    const { result } = renderHook(() => useReconciliationActions({ write: useAsyncAction(), load: vi.fn(), reconciliations: [] }));
    const setValues = vi.spyOn(result.current.reconciliationForm, "setFieldsValue");
    act(() => result.current.openReconciliation());
    expect(result.current.reconciliationOpen).toBe(true);
    expect(setValues).not.toHaveBeenCalled();
  });

  it("新增对账带出默认账户", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map((pool) => ({ ...pool, is_default: pool.id === 2 })));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    const options = vi.spyOn(poolChoices, "poolOptions");
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }, { timeout: 10_000 }));
    const modal = await screen.findByRole("dialog", { name: "新增资金对账" }, { timeout: 10000 });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("押金池"));
    await waitFor(() => expect(modal.querySelector('input[id$="account_label"]')).toHaveValue("押金池"));
    expect(options).toHaveBeenCalledTimes(1);
    options.mockRestore();
    expect(modal.querySelector("time")).toHaveTextContent(today());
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
