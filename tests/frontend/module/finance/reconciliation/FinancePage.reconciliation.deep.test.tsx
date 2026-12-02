import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { customReceipt, modalContent, pickSelect, reconciliationRows, ui } from "@fixtures/financePageDeepSetup";
import { FinancePage } from "@/finance/FinancePage";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { today } from "@/shared/lib/format";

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

describe("FinancePage：资金对账深覆盖", () => {
  it("选择资金池后显示余额，并按分计算实际余额的差异", async () => {
    Object.assign(reconciliationsApi, { preview: vi.fn().mockResolvedValue({ system_balance: "800.10" }) });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    expect(await within(modal).findByText("800.10")).toBeInTheDocument();
    await ui.type(within(modal).getByLabelText("账面余额"), "800.30");
    expect(await within(modal).findByText("0.20")).toBeInTheDocument();
  });

  it("切换资金池后，较晚返回的旧余额不能覆盖当前余额", async () => {
    let finishOld!: (value: { system_balance: string }) => void;
    const old = new Promise<{ system_balance: string }>((resolve) => { finishOld = resolve; });
    Object.assign(reconciliationsApi, { preview: vi.fn().mockImplementation((id: number) => id === 1 ? old : Promise.resolve({ system_balance: "200.00" })) });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 0, /押金池/);
    expect(await within(modal).findByText("200.00")).toBeInTheDocument();
    await act(async () => finishOld({ system_balance: "800.00" }));
    expect(within(modal).queryByText("800.00")).not.toBeInTheDocument();
    expect(within(modal).getByText("200.00")).toBeInTheDocument();
  });

  it("系统余额加载失败后可重试并显示余额", async () => {
    Object.assign(reconciliationsApi, { preview: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ system_balance: "25.00" }) });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await ui.click(await within(modal).findByRole("button", { name: "重试" }));
    expect(await within(modal).findByText("25.00")).toBeInTheDocument();
  });

  it("新增对账提交配置的自定义字段", async () => {
    customReceipt("FUNDRECON");
    vi.mocked(reconciliationsApi.create).mockResolvedValueOnce({
      id: 1, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营主池", status: "RESOLVED",
      system_balance: "800.00", statement_balance: "800.00", difference: "0.00", auto_matched: true,
    });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    expect(within(modal).queryByLabelText("对账账户")).toBeNull();
    await ui.type(within(modal).getByLabelText("账面余额"), "800");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "对账凭据");
    await ui.click(within(modal).getByRole("button", { name: /提交对账/ }));
    await waitFor(() => expect(vi.mocked(reconciliationsApi.create)).toHaveBeenCalledWith(
      expect.objectContaining({ form_extra: { receipt: "对账凭据" } }),
    ));
  });

  it("核销对账提交配置的自定义字段", async () => {
    customReceipt("FUNDCLEAR");
    vi.mocked(reconciliationRows).mockResolvedValueOnce([{
      id: 21, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营账户",
      system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN",
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /核销/ }));
    const modal = modalContent();
    await ui.type(within(modal).getByLabelText("处理说明"), "完成核对");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "核销凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认核销/ }));
    await waitFor(() => expect(vi.mocked(reconciliationsApi.resolve)).toHaveBeenCalledWith(
      21, "完成核对", [1], { receipt: "核销凭据" },
    ));
  });

  it("对账状态列显示未核销/已核销（对齐后端 ReconciliationStatus 语义）", async () => {
    vi.mocked(reconciliationRows).mockResolvedValue([
      { id: 31, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营账户", system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN" },
      { id: 33, pool_id: 1, reconciled_on: "2026-10-16", account_label: "经营主池", system_balance: "0.00", statement_balance: "0.00", difference: "0.00", status: "RESOLVED", auto_matched: true },
      { id: 32, pool_id: 1, reconciled_on: "2026-10-17", account_label: "经营账户", system_balance: "800.00", statement_balance: "800.00", difference: "0.00", status: "RESOLVED" },
    ]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    expect(await screen.findByText("未核销")).toBeInTheDocument();
    expect(screen.getByText("已核销")).toBeInTheDocument();
    const matched = screen.getByText("已对平").closest("tr")!;
    expect(within(matched).queryByRole("button", { name: "核销" })).toBeNull();
    // 不再出现质量域语义的「未结算/已处置」
    expect(screen.queryByText("已处置")).toBeNull();
  });



  it("新增对账预检：命中唯一约束（池+日期）时阻断提交并提示调整", async () => {
    // 初始加载即带入一条「同池+同日期」记录，模拟重复对账场景。
    vi.mocked(reconciliationRows).mockResolvedValueOnce([
      { id: 30, pool_id: 1, reconciled_on: today(), account_label: "经营账户", system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN" },
    ]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("账面余额"), "900.00");
    await ui.click(screen.getByRole("button", { name: /提交对账/ }));
    expect(await within(modal).findByText("该资金池在此日期已有对账记录")).toBeInTheDocument();
    expect(vi.mocked(reconciliationsApi.create)).not.toHaveBeenCalled();
  });

  it("对账页展示系统余额口径说明", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    expect(await screen.findByText(/系统余额是创建对账时截至对账日期的已入账流水累计净额/)).toHaveTextContent("不会改变已保存的对账和首次快照");
  });

  it("对账差异核销提交调用 reconciliationsApi.resolve", async () => {
    vi.mocked(reconciliationRows).mockResolvedValueOnce([{
      id: 21, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营账户", system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN",
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /核销/ }));
    const modal = modalContent();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    await ui.type(within(modal).getByLabelText("处理说明"), "已补录漏记流水");
    await ui.click(screen.getByRole("button", { name: /确认核销/ }));
    await waitFor(() => expect(vi.mocked(reconciliationsApi.resolve)).toHaveBeenCalledWith(21, "已补录漏记流水", [1], undefined));
  });

});
