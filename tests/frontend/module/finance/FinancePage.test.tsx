import { restoreFinanceColumnsAfterTest, setupFinancePage, depositRows, reconciliationRows, ui, pools, balance, deposits, cashflows, pickSelect } from "@fixtures/finance/financePageSetup";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as sessionState from "@/shared/state/session";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { FinancePage } from "@/finance/FinancePage";
import { Form } from "antd";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useTransferActions } from "@/finance/transfers/useTransferActions";
import { useReconciliationActions } from "@/finance/reconciliation/useReconciliationActions";
import { appMessage } from "@/shared/ui/appFeedback";
import { useDepositResources } from "@/finance/deposits/useDepositResources";
import { usePoolResources } from "@/finance/overview/usePoolResources";
import { useReconciliationResources } from "@/finance/reconciliation/useReconciliationResources";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";

import { reportsApi } from "@/shared/api/reports.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { poolsApi } from "@/shared/api/pools.api";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { transfersApi } from "@/shared/api/transfers.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { overviewMetrics, cashflowPage, poolBalancesResponse, studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { optionSetsApi } from "@/shared/api/options.api";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { previousReportPeriod } from "@/shared/lib/reportPeriod";

setupFinancePage("standard");

vi.mock("@/shared/api/attachments.api", () => ({ attachmentsApi: { proofs: async () => [] } }));
vi.mock("@/shared/api/cashflows.api");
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
vi.mock("@/business/shared/order_detail/OrderDetailDialog", () => ({
  OrderDetailDialog: ({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) => (
    <><button onClick={onChanged}>保存订单流水</button><button onClick={onClose}>返回占用明细</button></>
  ),
}));

describe("FinancePage：资金总览", () => {
  function mobileOverview() {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
  }

  it.each(["PC", "H5"])("%s 切到资金明细只读取一次，历史返回和前进按路由恢复页签", async platform => {
    if (platform === "H5") mobileOverview();
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([cashflows[0]], { total_in: "0.00", total_out: "500.00" }));
    function HistoryControls() {
      const navigate = useNavigate();
      const location = useLocation();
      return <>
        <output data-testid="finance-route">{location.search}</output>
        <button onClick={() => navigate(-1)}>历史后退</button>
        <button onClick={() => navigate(1)}>历史前进</button>
      </>;
    }
    renderLight(<MemoryRouter initialEntries={["/funds?tab=deposits", "/funds"]}>
      <HistoryControls /><FinancePage />
    </MemoryRouter>, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "资金明细" }));
    await waitFor(() => expect(screen.getByTestId("finance-route")).toHaveTextContent("tab=cashflows"));
    const panel = within(screen.getByRole("tabpanel", { name: "资金明细" }));
    if (platform === "H5") await ui.click(await panel.findByRole("button", { name: "展开详情" }));
    expect(await panel.findByText("ZC00001")).toBeVisible();
    expect(cashflowsApi.list).toHaveBeenCalledTimes(1);
    await ui.click(screen.getByRole("button", { name: "历史后退" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "押金" })).toHaveAttribute("aria-selected", "true"));
    await ui.click(screen.getByRole("button", { name: "历史前进" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "资金明细" })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledTimes(2));
  });

  it("电脑资本收支等待读取时立即显示加载反馈，返回后才显示汇总和空态", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(reportsApi.capitalLedger).mockImplementation(async () => {
      await pending;
      return { IN: { items: [], total: "0.00" }, OUT: { items: [], total: "0.00" } };
    });
    renderLight(<MemoryRouter initialEntries={["/funds?tab=capital"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    await waitFor(() => expect(reportsApi.capitalLedger).toHaveBeenCalledTimes(1));
    expect(screen.getByText("正在加载资本收支…")).toBeVisible();
    expect(document.querySelector(".finance-capital-ledger")).toBeNull();
    await act(async () => finish());
    expect(await screen.findByText("利润提取")).toBeVisible();
    expect(screen.queryByText("正在加载资本收支…")).toBeNull();
    expect(document.querySelector(".ant-tabs-tabpane-active:has(.finance-capital-ledger) .ui-stat__value")).toBeVisible();
  });

  it("手机资本收支等待两类汇总后再显示明细", async () => {
    mobileOverview();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(reportsApi.capitalLedger).mockImplementation(async () => {
      await pending;
      return { IN: { items: [], total: "0.00" }, OUT: { items: [], total: "0.00" } };
    });
    renderLight(<MemoryRouter initialEntries={["/funds?tab=capital"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    await waitFor(() => expect(reportsApi.capitalLedger).toHaveBeenCalledTimes(1));
    expect(document.querySelector(".finance-capital-ledger .ui-table-wrap")).toBeNull();
    await act(async () => finish());
    expect(await screen.findByText("利润提取")).toBeVisible();
    expect(screen.getByText("暂无数据")).toBeVisible();
  });

  it("手机对账等待账户核对结束再展示下方对账列表，核对失败也能查看", async () => {
    mobileOverview();
    let fail!: () => void;
    vi.mocked(reconciliationsApi.internalCheck).mockImplementationOnce(() => new Promise((_, reject) => {
      fail = () => reject(new Error("核对失败"));
    }));
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    await waitFor(() => expect(reconciliationsApi.internalCheck).toHaveBeenCalled());
    expect(screen.queryByRole("heading", { name: "资金对账" })).toBeNull();
    await act(async () => fail());
    expect(await screen.findByText("核对失败")).toBeVisible();
    expect(screen.getByRole("heading", { name: "资金对账" })).toBeVisible();
  });

  it("手机押金初次查询结束前不提前显示押金明细标题", async () => {
    mobileOverview();
    let finish!: () => void;
    vi.mocked(depositRows).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }));
    renderLight(<FinancePage initialFundsTab="deposits" />, { user: "admin" });
    await waitFor(() => expect(depositRows).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector(".deposit-panel")).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "押金明细" })).toBeNull();
    await act(async () => finish());
    expect(await screen.findByRole("heading", { name: "押金明细" })).toBeVisible();
  });

  it.each(["PC", "H5"])("%s 总览下钻与返回复用账户，重新激活资金中心刷新一次", async platform => {
    if (platform === "H5") mobileOverview();
    const view = renderLight(<FinancePage />, { user: "admin" });
    const account = () => screen.findByRole("button", { name: "查看经营主池账户明细" }, { timeout: 5000 });
    const trigger = await account();
    expect(employeesApi.list).not.toHaveBeenCalled();
    const list = vi.mocked(cashflowsApi.list).getMockImplementation()!;
    let startedOnOverview = false;
    vi.mocked(cashflowsApi.list).mockImplementationOnce(params => {
      startedOnOverview = trigger.isConnected;
      return list(params);
    });
    await ui.click(trigger);
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledWith(
      expect.objectContaining({ pool_id: 1, balance_flows: true, offset: 0 }), expect.any(AbortSignal),
    ));
    expect(startedOnOverview).toBe(true);
    expect(cashflowsApi.list).toHaveBeenCalledTimes(1);
    await ui.click(screen.getByRole("button", { name: "返回总览" }));
    const overviewButton = await account();
    vi.mocked(cashflowsApi.list).mockImplementationOnce(params => {
      startedOnOverview = overviewButton.isConnected;
      return list(params);
    });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(startedOnOverview).toBe(true);
    expect(cashflowsApi.list).toHaveBeenCalledTimes(2);
    expect(vi.mocked(cashflowsApi.list).mock.calls[1][0]).toMatchObject({
      offset: 0, pool_id: undefined, balance_flows: undefined,
      include_proof_files: platform === "PC" ? true : undefined,
    });
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    expect(await account()).toBe(overviewButton);
    expect(poolsApi.overview).toHaveBeenCalledTimes(1);
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    await waitFor(() => expect(poolsApi.overview).toHaveBeenCalledTimes(2));
  });

  it.each(["PC", "H5"])("%s 总览只在选择可用余额时加载余额走势", async platform => {
    if (platform === "H5") mobileOverview();
    vi.mocked(poolsApi.balanceTrend).mockResolvedValueOnce({ days: [] });
    renderLight(<FinancePage />, { user: "admin" });
    const switcher = await screen.findByRole("radiogroup", { name: "资金趋势指标" }, { timeout: 10_000 });
    expect(poolsApi.balanceTrend).not.toHaveBeenCalled();
    await ui.click(within(switcher).getByText("可用余额"));
    expect(await screen.findByText("当前业务期间暂无余额数据", {}, { timeout: 10_000 })).toBeVisible();
    await ui.click(within(switcher).getByText("每日收支"));
    expect(screen.queryByText("当前业务期间暂无余额数据")).not.toBeInTheDocument();
    expect(poolsApi.balanceTrend).toHaveBeenCalledTimes(1);
  });

  it.each(["PC", "H5"])("%s 可从资金构成打开可用余额明细", async platform => {
    if (platform === "H5") mobileOverview();
    renderLight(<FinancePage />, { user: "admin" });
    const amount = await screen.findByRole("button", { name: /可用余额/ });
    await ui.click(amount);
    const detail = await screen.findByRole("dialog", { name: "可用余额明细" });
    expect(detail).toHaveTextContent("1,400.00");
    expect(detail).toHaveTextContent("经营主池");
    await ui.click(within(detail).getByRole("button", { name: "返回总览" }));
    await waitFor(() => expect(detail).not.toBeVisible());
  });

  it.each(["总览", "走势"])("%s 余额明细返回后保留账户、日期、搜索和排序", async source => {
    const trend = source === "走势";
    const day = "2026-12-10";
    vi.mocked(poolsApi.balanceTrend).mockResolvedValue({ days: [{ day, balance: "680.01", accounts: [
      { pool_id: 1, balance: "-19.99", adjustment: "0.00", calibrated: false },
      { pool_id: 2, balance: "700.00", adjustment: "0.00", calibrated: false },
    ] }] });
    renderLight(<FinancePage />, { user: "admin" });
    const title = trend ? day + " 账户明细" : "可用余额明细";
    if (trend) {
      const switcher = await screen.findByRole("radiogroup", { name: "资金趋势指标" });
      await ui.click(within(switcher).getByText("可用余额"));
      const account = await screen.findByRole("combobox", { name: "余额趋势账户" });
      await ui.click(account);
      await ui.click(await screen.findByText("经营主池", { selector: ".ant-select-item-option-content" }));
      await ui.click(await screen.findByRole("combobox", { name: "查看余额明细日期" }));
      await ui.click(await screen.findByText(day, { selector: ".ant-select-item-option-content" }));
    } else {
      await ui.click(await screen.findByRole("button", { name: "查看可用余额明细" }));
    }
    const modal = within(await screen.findByRole("dialog", { name: title }));
    await ui.type(modal.getByLabelText("搜索余额账户"), "pool-a");
    await ui.click(modal.getByText("余额升序"));
    expect(modal.getByText(/匹配 1 个/)).toHaveTextContent(trend ? "-19.99" : "700.00");
    await ui.click(modal.getByRole("button", { name: "查看经营主池流水" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      pool_id: 1, occurred_to: trend ? day : "2026-12-15", balance_flows: true,
    }), expect.any(AbortSignal)));
    await ui.click(await screen.findByRole("button", { name: "返回总览" }));
    const restored = within(await screen.findByRole("dialog", { name: title }));
    expect(restored.getByLabelText("搜索余额账户")).toHaveValue("pool-a");
    expect(restored.getByRole("radio", { name: "余额升序" })).toBeChecked();
    await ui.clear(restored.getByLabelText("搜索余额账户"));
    expect(restored.getAllByRole("button", { name: /查看.*流水/ })).toHaveLength(trend ? 1 : 2);
  });

  it("分期占用明细按金额排序、搜索并在返回后保留页码", async () => {
    const items = Array.from({ length: 11 }, (_, i) => ({
      order_id: i + 1, order_no: "HS" + String(i + 1).padStart(4, "0"), amount: String(i + 1) + ".01",
    }));
    vi.mocked(poolsApi.occupiedOrders).mockResolvedValue({
      items: [...items, { order_id: 12, order_no: "TH0012", amount: "0.10" }], total_amount: "66.21",
    });
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "查看分期资金占用明细" }));
    const modal = await screen.findByRole("dialog", { name: "分期资金占用明细" });
    const panel = within(modal);
    expect(await panel.findByRole("button", { name: "HS0011" })).toBeVisible();
    expect(panel.getAllByRole("button", { name: "复制订单号" })).toHaveLength(10);
    await ui.type(panel.getByLabelText("搜索占用订单号"), "hs");
    expect(modal).toHaveTextContent("匹配 11 笔 · 小计 ¥66.11");
    await ui.click(panel.getByText("金额升序"));
    expect(panel.queryByRole("button", { name: "HS0011" })).toBeNull();
    await ui.click(panel.getByText("2"));
    await ui.click(await panel.findByRole("button", { name: "HS0011" }));
    await ui.click(await screen.findByRole("button", { name: "保存订单流水" }));
    await ui.click(screen.getByRole("button", { name: "返回占用明细" }));
    expect(await screen.findByRole("button", { name: "HS0011" })).toBeVisible();
    expect(screen.getByLabelText("搜索占用订单号")).toHaveValue("hs");
    expect(screen.queryByRole("button", { name: "HS0001" })).toBeNull();
  });

  it.each(["PC", "H5"])("%s 从占用订单保存流水后保留弹窗并同步总览金额", async platform => {
    if (platform === "H5") mobileOverview();
    const overview = vi.mocked(poolsApi.overview).getMockImplementation()!;
    const before = await overview();
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ ...before, in_transit_cost: "100.00", total_funds: "1700.00" })
      .mockResolvedValueOnce({ ...before, in_transit_cost: "200.00", total_funds: "1800.00" });
    const occupied = (amount: string) => ({ items: [{ order_id: 7, order_no: "HS0123", amount }], total_amount: amount });
    vi.mocked(poolsApi.occupiedOrders).mockResolvedValueOnce(occupied("100.00")).mockResolvedValueOnce(occupied("200.00"));
    renderLight(<FinancePage />, { user: "admin" });
    const capital = () => screen.findByRole("button", { name: platform === "PC" ? "查看在途成本明细" : /在途成本/ }, { timeout: 10000 });
    expect(await capital()).toHaveTextContent("100.00");
    await ui.click(await capital());
    await ui.click(await screen.findByRole("button", { name: "HS0123" }));
    await ui.click(await screen.findByRole("button", { name: "保存订单流水" }));
    await ui.click(screen.getByRole("button", { name: "返回占用明细" }));
    const detail = await screen.findByRole("dialog", { name: "在途成本明细" });
    await waitFor(() => expect(detail).toHaveTextContent("200.00"));
    await ui.click(within(detail).getByRole("button", { name: "返回总览" }));
    expect(await capital()).toHaveTextContent("200.00");
  });

  it.each(["PC", "H5"])("%s 无押金页签权限时保留占用金额并去掉无效下钻", async platform => {
    if (platform === "H5") mobileOverview();
    const useSession = sessionState.useSession;
    const session = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
      ...useSession(), can: code => ["finance.overview.read", "deposit.read", "deposit.read.studio"].includes(code),
    }));
    onTestFinished(() => session.mockRestore());
    renderLight(<FinancePage />, { user: "finance" });
    const capital = await screen.findByRole("region", { name: "资金构成" }, { timeout: 10000 });
    expect(within(capital).getByText("押金占用").closest(".ui-stat")).toHaveTextContent("200.00");
    expect(screen.queryByRole("tab", { name: "押金" })).toBeNull();
    expect(screen.queryAllByRole("button", { name: /押金占用/ })).toHaveLength(0);
  });

  it("从资金明细保存订单流水后重新读取明细和账户余额", async () => {
    const before = await vi.mocked(poolsApi.overview).getMockImplementation()!();
    vi.mocked(poolsApi.overview).mockResolvedValueOnce(before).mockResolvedValueOnce({
      ...before, available: "1350.00", total_funds: "1550.00",
      items: before.items.map(row => row.pool_id === 1 ? { ...row, available: "650.00" } : row),
    });
    const page = (amount: string) => cashflowPage([{ ...cashflows[0], order_id: 5, amount }], { total_in: "0.00", total_out: amount });
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(page("500.00")).mockResolvedValueOnce(page("550.00"));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=cashflows"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    const row = (await screen.findByText("ZC00001", {}, { timeout: 10000 })).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "HS0001" }));
    await ui.click(screen.getByRole("button", { name: "保存订单流水" }));
    await ui.click(screen.getByRole("button", { name: "返回占用明细" }));
    await screen.findByRole("cell", { name: "550.00" }, { timeout: 10000 });
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    expect(await screen.findByRole("button", { name: /可用余额/ })).toHaveTextContent("1,350.00");
  });

  it("手机资金账户摘要展示余额和状态，展开可查看押金和收支", async () => {
    mobileOverview();
    renderLight(<FinancePage />, { user: "admin" });
    const panel = await screen.findByRole("tabpanel", { name: "总览" });
    const name = await within(panel).findByText("经营主池");
    expect(within(panel).queryByRole("heading", { name: /^总览$/ })).not.toBeInTheDocument();
    expect(within(panel).getByRole("img", { name: /^资金构成，/ })).toBeVisible();
    expect(within(panel).getByText("分期资金占用", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("0.00");
    const record = name.closest(".h5-record") as HTMLElement;
    expect(record).not.toBeNull();
    const fields = () => [...record.querySelectorAll("[data-field-key]")].map(field => field.getAttribute("data-field-key"));
    expect(fields()).toEqual(["pool_code", "status", "available"]);
    const accounts = within(panel).getByRole("heading", { name: "资金账户" }).closest("section")!;
    expect(within(accounts).getByRole("button", { name: "划转" })).toBeVisible();
    await ui.click(within(record).getByRole("button", { name: "更多字段" }));
    expect(fields().sort()).toEqual(["available", "deposit_held", "expense", "income", "pool_code", "status"]);
    await ui.click(within(record).getByRole("button", { name: "收起字段" }));
    expect(fields()).toEqual(["pool_code", "status", "available"]);
  });
  it("手机总览按在途成本与押金分别展示构成，跨月业务期与累计待核销差异分开", async () => {
    mobileOverview();
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({
      ...overviewMetrics("3000.00"), available: "5700.00", deposit_held: "500.00", installment_occupied: "800.00",
      total_funds: "10000.00",
      period: { ...overviewMetrics().period, opening: "5609.99", inflow: "120.00", outflow: "30.00",
        net: "90.00", transfer_in: "45.01", transfer_out: "45.00" },
      open_count: 2, open_difference: "16.00",
      items: [{ ...balance, pool_id: 1, pool_name: "经营主池", pool_code: "POOL-A", is_default: true, note: null, status: "ACTIVE", available: "5700.00", deposit_held: "500.00" }],
    });
    renderLight(<FinancePage />, { user: "admin" });
    const ring = await screen.findByRole("img", { name: /资金构成，.*在途成本 30.0%/ });
    const capital = ring.closest(".h5-funds-capital") as HTMLElement;
    expect(capital).toHaveTextContent("¥10,000.00");
    expect([...capital.querySelectorAll(".h5-funds-pie__share")].map(node => node.textContent))
      .toEqual(["57%", "30%", "5%", "8%"]);
    expect(ring).not.toHaveTextContent("%");
    expect(ring).toHaveAccessibleName(/可用余额 57.0%/);
    expect(within(capital).getByText("在途成本").closest(".ui-stat")).toHaveTextContent("¥3,000.00");
    expect(within(capital).getByText("押金占用").closest(".ui-stat")).toHaveTextContent("¥500.00");
    expect(capital).not.toHaveTextContent(/库存占用|在途净额|重复押金/);
    await userEvent.click(within(capital).getByRole("button", { name: "资金构成说明" }));
    const explanation = await screen.findByRole("tooltip");
    expect(explanation).toHaveTextContent("在途成本不含押金收支");
    expect(explanation).toHaveTextContent("押金占用为当前在押余额");
    const period = screen.getByRole("region", { name: "本期资金变化" });
    expect(period).toHaveTextContent("2026-11-21 至 2026-12-20");
    expect(screen.getByText(/截至 2026-12-15/)).toBeVisible();
    expect(period).toHaveTextContent("净流入¥90.00");
    expect(period).toHaveTextContent(/转入\s*¥45\.01/);
    expect(period).toHaveTextContent(/转出\s*¥45(?![\d.])/);
    expect(period).toHaveTextContent(/累计待核销.*2 笔.*¥16.00/);
  });
  it("手机总览负余额不绘制占比，保留实际金额且只读用户不可划转", async () => {
    mobileOverview();
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({
      ...overviewMetrics("150.00"), available: "-80.00", deposit_held: "0.00",
      total_funds: "70.00", items: [],
    });
    renderLight(<FinancePage />, { user: "viewer" });
    expect(await screen.findByText("¥-80.00")).toBeVisible();
    expect(screen.queryByRole("img", { name: /^资金构成/ })).toBeNull();
    expect(screen.getByText(/仅展示金额/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "划转" })).toBeNull();
    expect(orderFormFieldsApi.list).not.toHaveBeenCalledWith("FUNDTRANSFER", true);
  });

  it("手机划转预览使用所选账户的可用余额并遵循隐藏列", async () => {
    mobileOverview();
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "FUND_POOLS", label: "资金账户",
      columns: [{ key: "available", label: "可用余额", locked: false, is_visible: false, sort_order: 0 }],
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    const row = (await screen.findByText("经营主池")).closest(".h5-record") as HTMLElement;
    expect(row.querySelector('[data-field-key="available"]')).toBeNull();
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("FUNDTRANSFER", true));
    expect(orderFormFieldsApi.deviceLayouts).toHaveBeenCalledWith("FUNDTRANSFER");
    expect(orderFormFieldsApi.listSectionLabels).toHaveBeenCalledWith("FUNDTRANSFER");
    expect(employeesApi.list).not.toHaveBeenCalled();
    expect(transfersApi.create).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const dialog = (await screen.findByLabelText("划转金额")).closest<HTMLElement>('[role="dialog"]')!;
    await pickSelect(dialog, 0, /经营主池/);
    await pickSelect(dialog, 1, /押金池/);
    const preview = within(dialog).getByRole("region", { name: "划转预览" });
    expect(preview).toHaveTextContent(/转出.*经营主池.*转入.*押金池/);
    expect(preview).not.toHaveTextContent("当前可用");
    expect(preview.querySelector(".ui-money")).toBeNull();
  });
  it("电脑端资金构成只列一次分项，小额分期保留占比，划转和余额对比归入账户表", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({
      items: pools.map(pool => ({ ...balance, pool_id: pool.id, pool_code: pool.code,
        pool_name: pool.name, status: pool.status, is_default: false, note: null })),
      available: "1400.00", deposit_held: "200.00", ...overviewMetrics("300.00"),
      installment_occupied: "0.01", total_funds: "1900.01",
    });
    renderLight(<FinancePage />, { user: "admin" });
    const capital = await screen.findByRole("region", { name: "资金构成" });
    expect(screen.getAllByText("在途成本")).toHaveLength(1);
    expect(capital).toHaveTextContent("分期资金占用0.01<0.1%");
    expect(capital).toHaveTextContent("截至 2026-12-15");
    const accounts = screen.getByRole("region", { name: "资金账户" });
    expect(within(accounts).getByRole("button", { name: "划转" })).toBeEnabled();
    expect(within(accounts).getAllByRole("row")).toHaveLength(3);
    expect(within(accounts).getAllByText("700.00")).toHaveLength(2);
    const search = within(accounts).getByLabelText("资金账户搜索");
    await ui.type(search, "pool-a");
    expect(accounts).toHaveTextContent("可用余额小计 ¥700.00");
    expect(within(accounts).queryByText("押金池")).toBeNull();
    await ui.clear(search);
    for (const [label, direction] of [["收入", "IN"], ["支出", "OUT"]]) {
      await ui.click(await screen.findByRole("button", { name: `查看经营主池${label}流水` }));
      await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
        pool_id: 1, direction, balance_flows: true, occurred_to: "2026-12-15", occurred_from: undefined, exclude_transfers: undefined,
      }), expect.any(AbortSignal)));
      await ui.click(await screen.findByRole("button", { name: "返回总览" }));
    }
    await ui.click(await screen.findByRole("button", { name: "从经营主池划转" }));
    const modal = await screen.findByRole("dialog", { name: "资金账户划转" });
    expect(await within(modal).findByRole("region", { name: "划转预览" })).toHaveTextContent(/转出.*经营主池.*转入.*待选择/);
  });
  it("电脑端隐藏账户余额后，余额图和表格同步隐藏，仍可查看合计", async () => {
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "FUND_POOLS", label: "资金账户",
      columns: [{ key: "available", label: "可用余额", locked: false, is_visible: false, sort_order: 0 }],
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: "经营主池" });
    await waitFor(() => expect(screen.queryByRole("columnheader", { name: "可用余额" })).toBeNull());
    await ui.type(screen.getByLabelText("资金账户搜索"), "经营");
    expect(screen.queryByText("700.00")).toBeNull();
    expect(screen.queryByText(/可用余额小计/)).toBeNull();
    expect(screen.getByRole("region", { name: "资金构成" })).toHaveTextContent("1,400.00");
  });
  it.each(["PC", "H5"])("%s 押金占用可按账户编码选择同名账户", async platform => {
    if (platform === "H5") mobileOverview();
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map(pool => ({ ...pool, name: "同名账户" })));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: "新增占用" }, { timeout: 10_000 }));
    const modal = await screen.findByRole("dialog", { name: "新增押金占用" }, { timeout: 10_000 });
    await waitFor(() => expect(modal.querySelector(".ant-select-selector")).not.toBeNull());
    await pickSelect(modal, 0, /同名账户（POOL-B）/);
    expect(modal).toHaveTextContent("同名账户（POOL-B）");
  });

  it.each(["PC", "H5"])("%s 总览和划转一致区分同名账户", async (platform) => {
    if (platform === "H5") mobileOverview();
    vi.mocked(poolsApi.list).mockResolvedValueOnce(pools.map(pool => ({ ...pool, name: "同名账户" })));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("region", { name: "资金构成" });
    expect(await screen.findByText("同名账户（POOL-A）")).toBeInTheDocument();
    expect(screen.getByText("同名账户（POOL-B）")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const modal = (await screen.findByLabelText("划转金额")).closest<HTMLElement>('[role="dialog"]')!;
    await pickSelect(modal, 0, /同名账户（POOL-A）/);
    await pickSelect(modal, 1, /同名账户（POOL-B）/);
    if (platform === "H5") expect(within(modal).getByRole("region", { name: "划转预览" }))
      .toHaveTextContent(/转出.*同名账户（POOL-A）.*转入.*同名账户（POOL-B）/);
  });
  it.each(["PC", "H5"])("%s 只有一个启用账户时禁用划转并说明原因", async (platform) => {
    if (platform === "H5") mobileOverview();
    vi.mocked(poolsApi.list).mockResolvedValueOnce(pools.map(pool => ({ ...pool, status: pool.id === 1 ? "DISABLED" : "ACTIVE" })));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("region", { name: "资金构成" });
    const transfer = screen.getByRole("button", { name: "划转" });
    expect(transfer).toBeDisabled();
    expect(transfer).toHaveAccessibleDescription("划转需要至少两个启用的资金账户");
  });
  it("资金总览不分页并完整显示超过十个资金账户", async () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      ...balance, pool_id: index + 1, pool_code: `POOL-${index + 1}`,
      pool_name: `账户${index + 1}`, status: "ACTIVE", is_default: false, note: null,
    }));
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({
      items, available: "5700.00", deposit_held: "500.00", ...overviewMetrics("3000.00"), installment_occupied: "800.00",
      open_count: 2, open_difference: "16.00",
      period: { ...overviewMetrics().period, opening: "5610.00", inflow: "120.00", outflow: "30.00", net: "90.00", transfer_in: "45.00", transfer_out: "45.00" },
      total_funds: "10000.00",
    });
    renderLight(<FinancePage />, { user: "admin" });
    expect(await screen.findByRole("cell", { name: "账户12" })).toBeInTheDocument();
    const overview = screen.getByRole("tabpanel", { name: "总览" });
    expect(within(overview).queryByRole("heading", { name: /^总览$/ })).not.toBeInTheDocument();
    const ring = within(overview).getByRole("region", { name: "资金构成" });
    expect(ring).toHaveTextContent("10,000.00");
    expect(within(ring).getByText("在途成本", { exact: true }).closest(".ui-stat")).toHaveTextContent("3,000.00");
    expect(ring).toHaveTextContent("在途成本3,000.0030.0%");
    expect(ring).toHaveTextContent("分期资金占用800.008.0%");
    const period = within(overview).getByRole("region", { name: "本期资金变化" });
    expect(period).toHaveTextContent("2026-11-21 至 2026-12-20");
    expect(period).toHaveTextContent("净流入90.00");
    expect(period).toHaveTextContent("转入 45.00 元");
    expect(period).toHaveTextContent("2 笔，逐笔绝对值合计 16.00 元");
    expect(ring).toHaveTextContent("押金占用500.005.0%");
    expect(overview).not.toHaveTextContent(/库存占用|在途净额|重复押金/);
    await userEvent.click(within(ring).getByRole("button", { name: "资金构成说明" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("在途成本不含押金收支");
    expect(within(overview).getAllByRole("row")).toHaveLength(13);
    expect(overview.querySelector(".ant-pagination")).toBeNull();
  });

  it("资金直达首帧展示已返回的有效余额，操作等账户就绪且只读取一次", async () => {
    const { prepareOverviewEntry, peekOverview } = await import("@/finance/overview/overviewEntry");
    const original = window.location.href;
    const state = window.history.state;
    window.history.replaceState(null, "", "#/funds");
    const data = { items: [], available: "120.00", deposit_held: "0", ...overviewMetrics("0"), total_funds: "120.00" };
    vi.mocked(poolsApi.overview).mockResolvedValueOnce(data);
    const clear = prepareOverviewEntry();
    try {
      await waitFor(() => expect(peekOverview()).toBe(data));
      expect(renderHook(() => usePoolResources(true, false)).result.current.refreshingOverview).toBeNull();
      const { result } = renderHook(() => usePoolResources());
      expect(result.current.refreshingOverview).toBe(data);
      expect(result.current.fundsReady).toBe(false);
      await act(async () => { await result.current.loadPools(); });
      expect(result.current.overview).toBe(data);
      expect(result.current.fundsReady).toBe(true);
      expect(peekOverview()).toBeUndefined();
      expect(poolsApi.overview).toHaveBeenCalledTimes(1);

      const invalid = { ...data, total_funds: "invalid" };
      vi.mocked(poolsApi.overview).mockResolvedValueOnce(invalid);
      prepareOverviewEntry();
      await waitFor(() => expect(peekOverview()).toBe(invalid));
      expect(renderHook(() => usePoolResources()).result.current.refreshingOverview).toBeNull();
      window.history.replaceState({ key: "other" }, "", "#/funds");
      expect(peekOverview()).toBeUndefined();
    } finally {
      clear?.();
      window.history.replaceState(state, "", original);
    }
  });

  it("手机资金页隐藏预挂后激活首帧显示预览，真实余额返回前禁止资金操作", async () => {
    const { beginOverviewPress, prepareOverviewEntry, prefetchOverviewPreview } = await import("@/finance/overview/overviewEntry");
    const client = await import("@/shared/api/client");
    const original = window.location.href;
    const state = window.history.state;
    const preview = { items: [], available: "120.00", deposit_held: "0", ...overviewMetrics("0"), total_funds: "120.00" };
    const current = { ...preview, available: "125.00", total_funds: "125.00" };
    const cached = vi.spyOn(client, "peekFreshGet").mockReturnValue(preview);
    let finish!: (value: typeof current) => void;
    const pending = new Promise<typeof current>(resolve => { finish = resolve; });
    vi.mocked(poolsApi.overview).mockResolvedValueOnce(preview).mockReturnValueOnce(pending);
    onTestFinished(() => {
      cached.mockRestore();
      window.history.replaceState(state, "", original);
    });
    window.history.replaceState(null, "", "#/workbench");
    await prefetchOverviewPreview(() => true);
    await prefetchOverviewPreview(() => true);
    expect(poolsApi.overview).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, "", "#/customers");
    const press = beginOverviewPress(true);
    cached.mockReturnValue(undefined);
    const { result, rerender } = renderHook(active => usePoolResources(active), { initialProps: false });
    expect(result.current.refreshingOverview).toBeNull();
    window.history.replaceState(null, "", "#/funds");
    const clear = prepareOverviewEntry(press);
    onTestFinished(() => clear?.());
    rerender(true);
    expect(result.current.refreshingOverview?.available).toBe("120.00");
    expect(result.current.fundsLoading).toBe(true);
    let load!: Promise<void>;
    act(() => { load = result.current.loadPools(); });
    expect(result.current.refreshingOverview?.available).toBe("120.00");
    expect(result.current.overview).toBeNull();
    expect(result.current.fundsReady).toBe(false);
    expect(result.current.balances).toEqual({});
    await act(async () => { finish(current); await load; });
    expect(result.current.fundsReady).toBe(true);
    expect(result.current.overview?.available).toBe("125.00");
    expect(result.current.refreshingOverview).toBeNull();
    expect(poolsApi.overview).toHaveBeenCalledTimes(2);
  });

  it.each(["未授权", "桌面", "已过期", "发生写入", "更换工作室"])("手机总览预览在%s时不复用", async reason => {
    const { beginOverviewPress, prepareOverviewEntry, prefetchOverviewPreview, peekOverview } = await import("@/finance/overview/overviewEntry");
    const client = await import("@/shared/api/client");
    const teams = await import("@/shared/api/teamSelection");
    const original = window.location.href;
    const state = window.history.state;
    const preview = { items: [], available: "120.00", deposit_held: "0", ...overviewMetrics("0"), total_funds: "120.00" };
    const cached = vi.spyOn(client, "peekFreshGet").mockReturnValue(reason === "已过期" ? undefined : preview);
    const team = vi.spyOn(teams, "requestTeamId").mockReturnValue(1);
    onTestFinished(() => {
      cached.mockRestore();
      team.mockRestore();
      window.history.replaceState(state, "", original);
    });
    window.history.replaceState(null, "", "#/workbench");
    vi.mocked(poolsApi.overview).mockResolvedValue(preview);
    await prefetchOverviewPreview(() => reason !== "未授权");
    if (reason === "未授权") expect(poolsApi.overview).not.toHaveBeenCalled();
    if (reason === "更换工作室") team.mockReturnValue(2);
    const press = beginOverviewPress(reason !== "桌面");
    if (reason === "发生写入") client.clearApiCache();
    window.history.replaceState(null, "", "#/funds");
    const clear = prepareOverviewEntry(press);
    onTestFinished(() => clear?.());
    expect(peekOverview()).toBeUndefined();
  });

  it("资金总览卸载后旧刷新回调不再发起请求", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValue({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" });
    const { result, unmount } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    const reload = result.current.loadPools;
    const count = vi.mocked(poolsApi.overview).mock.calls.length;
    unmount();
    await act(async () => { await reload(); });
    expect(poolsApi.overview).toHaveBeenCalledTimes(count);
  });

  it("划转提交后离开资金中心，完成时不再刷新原页面或显示旧账户提示", async () => {
    let finish!: () => void;
    const pending = new Promise<never>((resolve) => { finish = () => resolve({ transfer_id: "TRF-1" } as never); });
    const create = vi.mocked(transfersApi.create).mockClear().mockReturnValueOnce(pending);
    const success = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    const load = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useTransferActions({ load, write: useAsyncAction() }));
    renderLight(<Form form={result.current.transferForm} />);
    try {
      act(() => result.current.openTransfer());
      const values = { source_pool_id: 1, target_pool_id: 2, amount: "10", occurred_on: "2026-12-01" };
      let submitted!: Promise<void>;
      act(() => { submitted = result.current.submitTransfer(values); void result.current.submitTransfer(values); });
      expect(create).toHaveBeenCalledTimes(1);
      unmount();
      await act(async () => { finish(); await submitted; });
      expect(load).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
    } finally {
      success.mockRestore();
    }
  });

  it("划转失败后重试复用请求键，新划转使用独立请求键", async () => {
    const create = vi.mocked(transfersApi.create).mockClear()
      .mockRejectedValueOnce(new Error("网络超时")).mockResolvedValue({ transfer_id: "TRF-2" } as never);
    const load = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTransferActions({ load, write: useAsyncAction() }));
    renderLight(<Form form={result.current.transferForm} />);
    const values = { source_pool_id: 1, target_pool_id: 2, amount: "10", occurred_on: "2026-12-01" };
    act(() => result.current.openTransfer());
    await act(async () => result.current.submitTransfer(values));
    expect(result.current.transferOpen).toBe(true);
    expect(load).not.toHaveBeenCalled();
    const closeNotice = vi.fn();
    const success = vi.spyOn(appMessage, "success").mockReturnValueOnce(closeNotice as unknown as ReturnType<typeof appMessage.success>);
    try {
      await act(async () => result.current.submitTransfer(values));
      expect(result.current.transferOpen).toBe(false);
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
      expect(closeNotice).not.toHaveBeenCalled();
      act(() => result.current.openTransfer());
      expect(closeNotice).toHaveBeenCalledOnce();
    } finally {
      success.mockRestore();
    }
    await act(async () => result.current.submitTransfer(values));
    expect(create.mock.calls[2][1]).not.toBe(create.mock.calls[0][1]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(["划转", "对账", "核销"] as const)("%s已保存后刷新失败不误报写入失败", async (kind) => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(transfersApi.create).mockResolvedValue({} as never);
    vi.mocked(reconciliationsApi.create).mockResolvedValue({ auto_matched: false } as never);
    vi.mocked(reconciliationsApi.resolve).mockResolvedValue({} as never);
    const { result } = renderHook(() => {
      const write = useAsyncAction();
      const load = async () => { throw new Error("刷新失败"); };
      return { write, transfer: useTransferActions({ load, write }), reconciliation: useReconciliationActions({ load, write, reconciliations: [] }) };
    });
    renderLight(<><Form form={result.current.transfer.transferForm} /><Form form={result.current.reconciliation.reconciliationForm} /><Form form={result.current.reconciliation.resolveForm} /></>);
    if (kind === "核销") act(() => result.current.reconciliation.setResolveTarget({ id: 7 } as never));
    await act(async () => {
      if (kind === "划转") await result.current.transfer.submitTransfer({ source_pool_id: 1, target_pool_id: 2, amount: "10", occurred_on: "2026-12-01" });
      else if (kind === "对账") await result.current.reconciliation.submitReconciliation({ pool_id: 1, reconciled_on: "2026-12-01", statement_balance: "10", expected_system_balance: "10" }, () => undefined);
      else await result.current.reconciliation.resolveReconciliation({ reason: "已核对" });
    });
    const api = kind === "划转" ? transfersApi.create : kind === "对账" ? reconciliationsApi.create : reconciliationsApi.resolve;
    expect(api).toHaveBeenCalledTimes(1);
    expect(result.current.write.error).toBeNull();
    expect(warning).toHaveBeenCalledWith("资金操作已保存，但刷新失败，请手动刷新");
    warning.mockRestore();
  });
  it.each(["admin", "finance", "operator", "auditor", "viewer"])("%s 的资金操作入口在手机和电脑权限一致", async (user) => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia");
    const inspect = async (mobile: boolean) => {
      media.mockImplementation((query) => ({
        ...base, media: query, matches: mobile && query.includes("(max-width: 640px)"),
      }));
      const view = renderLight(<FinancePage />, { user });
      await screen.findByRole("tab", { name: "总览" });
      const transfer = Boolean(screen.queryByRole("button", { name: /^划转$/ }));
      await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
      await waitFor(() => expect(screen.queryByText("正在打开…")).not.toBeInTheDocument());
      const studio = Boolean(screen.queryByRole("button", { name: "记一笔" }));
      await ui.click(screen.getByRole("tab", { name: "押金" }));
      await waitFor(() => expect(screen.queryByText("正在打开…")).not.toBeInTheDocument());
      const deposit = Boolean(screen.queryByRole("button", { name: "新增占用" }));
      await ui.click(screen.getByRole("tab", { name: "对账" }));
      await waitFor(() => expect(screen.queryByText("正在打开…")).not.toBeInTheDocument());
      const reconciliation = Boolean(screen.queryByRole("button", { name: "新增对账" }));
      view.unmount();
      return { transfer, studio, deposit, reconciliation };
    };
    const mobile = await inspect(true);
    const desktop = await inspect(false);
    const allowed = user === "admin" || user === "finance";
    expect(mobile).toEqual(desktop);
    expect(mobile).toEqual({ transfer: allowed, studio: allowed, deposit: allowed, reconciliation: allowed });
    media.mockRestore();
  });

  it("手机只读员工展开和收起资金对账明细", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 1, pool_id: 1, reconciled_on: "2026-10-01", account_label: "历史对账账户",
      system_balance: "0.00", statement_balance: "0.00", difference: "0.00", status: "OPEN",
      operation_operators: [],
    }]);
    renderLight(<FinancePage />, { user: "viewer" });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    const row = (await screen.findByText("历史对账账户")).closest("tr") as HTMLElement;
    for (const name of ["账户自动核对", "资金对账"]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeVisible();
    }
    expect(within(row).getByText("¥0.00")).toBeVisible();
    await ui.click(within(row).getByRole("button", { name: "展开详情" }));
    expect(within(row).getByText("系统余额")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^(新增对账|转为校准|更正余额|核销)$/ })).not.toBeInTheDocument();
    const collapse = within(row).getByRole("button", { name: "收起详情" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await ui.click(collapse);
    expect(within(row).getByRole("button", { name: "展开详情" })).toHaveAttribute("aria-expanded", "false");
    expect(within(row).queryByText("系统余额")).toBeNull();
  });

  it.each(["押金", "工作室运营"])("手机只读员工展开和收起%s记录的详细字段", async (tab) => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    vi.mocked(depositRows).mockResolvedValue(deposits as never);
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([{
      id: 51, flow_no: "STUDIO-51", pool_id: 1, occurred_on: "2026-10-20", category: "房租",
      direction: "OUT", amount: "100.00", source_type: "MANUAL", source: "MANUAL",
      ledger_type: "STUDIO", accounting_attribute: "OPERATING_EXPENSE", is_reversed: false,
    }] as never));
    renderLight(<FinancePage />, { user: "viewer" });
    await ui.click(screen.getByRole("tab", { name: tab }));
    const text = await screen.findByText(tab === "押金" ? "CP0016" : "房租");
    if (tab === "押金") expect(text.closest('[data-field-key="counterparty"]')).toHaveTextContent("合作方CP0016");
    const row = text.closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "展开详情" }));
    expect(within(row).queryByText("操作")).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /编辑|删除|释放|登记损失|补关联/ })).not.toBeInTheDocument();
    if (tab === "工作室运营") expect(within(row).getByText("STUDIO-51")).toBeVisible();
    const collapse = within(row).getByRole("button", { name: "收起详情" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await ui.click(collapse);
    expect(within(row).getByRole("button", { name: "展开详情" })).toHaveAttribute("aria-expanded", "false");
  });

  it("押金及对账历史动作显示中文，未知动作保留原值", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 9, username: "former", display_name: "历史员工", is_active: false }]);
    const operation = (operation_key: string) => ({ operation_key, operator_user_ids: [9], occurred_at: "2026-10-01T12:00:00" });
    vi.mocked(depositRows).mockResolvedValue([{ ...deposits[0], action_history: [], operation_operators: [operation("CREATE"), operation("RELEASE"), operation("LOSS"), operation("CANCEL"), operation("UPDATE"), operation("UNKNOWN")] }] as never);
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 1, pool_id: 1, reconciled_on: "2026-10-01", account_label: "历史对账账户",
      system_balance: "0.00", statement_balance: "0.00", difference: "0.00", status: "OPEN",
      operation_operators: [operation("CREATE"), operation("RESOLVE"), operation("UPDATE"), operation("UNKNOWN")],
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const expand = await screen.findByRole("button", { name: "展开其余 5 条" });
    const history = expand.closest("td")!;
    expect(history).toHaveTextContent("UNKNOWN：历史员工");
    expect(history).not.toHaveTextContent("占用：历史员工");
    await ui.click(expand);
    for (const label of ["占用", "释放", "损失", "取消", "最后编辑", "UNKNOWN"]) {
      expect(history).toHaveTextContent(label + "：历史员工");
    }
    await ui.click(within(history).getByRole("button", { name: "收起记录" }));
    expect(history).not.toHaveTextContent("占用：历史员工");
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    const row = (await screen.findByText("历史对账账户")).closest("tr") as HTMLElement;
    expect(screen.getByRole("combobox", { name: "对账资金账户" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "对账状态" })).toBeInTheDocument();
    expect(row).toHaveTextContent("UNKNOWN：历史员工");
    expect(row).not.toHaveTextContent("创建：历史员工");
    await ui.click(within(row).getByRole("button", { name: "展开其余 3 条" }));
    for (const action of ["创建", "核销", "UPDATE"]) expect(row).toHaveTextContent(action + "：历史员工");
    await ui.click(within(row).getByRole("button", { name: "收起记录" }));
    expect(row).not.toHaveTextContent("创建：历史员工");
  });
  it("重新加载失败后总览不再展示旧账户", async () => {
    const view = renderLight(<FinancePage active />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    vi.mocked(poolsApi.overview).mockRejectedValueOnce(new Error("账户加载失败"));
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    const error = await screen.findByRole("alert");
    expect(screen.queryByRole("cell", { name: /经营主池/ })).not.toBeInTheDocument();
    expect(screen.queryByText("资金数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本期资金变化" })).toBeNull();
    expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("不可用");
    await ui.click(within(error).getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("cell", { name: /经营主池/ })).toBeInTheDocument();
  });
  it("资金账户加载失败时工作室登记禁用，重试成功后恢复", async () => {
    vi.mocked(poolsApi.overview).mockRejectedValueOnce(new Error("账户不可用"));
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [] }) as never);
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([{ id: 51, flow_no: "STUDIO-51", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "100.00", source_type: "MANUAL", source: "MANUAL", ledger_type: "STUDIO", accounting_attribute: "OPERATING_EXPENSE", is_reversed: false }] as never));
    renderLight(<FinancePage />, { user: "admin" });
    const fundError = await screen.findByRole("alert");
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    expect(await screen.findByRole("button", { name: "记一笔" })).toBeDisabled();
    const row = (await screen.findByText("STUDIO-51")).closest("tr") as HTMLElement;
    expect(within(row).getByRole("button", { name: "编辑" })).toBeDisabled();
    await ui.click(within(fundError).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "记一笔" })).toBeEnabled());
    expect(within(row).getByRole("button", { name: "编辑" })).toBeEnabled();
  });
  it("账户刷新后原账户不可见时不得继续登记", async () => {
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : code === "STUDIO_EXPENSE_ITEM" ? [{ value: "房租", label: "房租" }] : [] }) as never);
    const view = renderLight(<FinancePage active />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    await ui.click(await screen.findByRole("button", { name: "记一笔" }));
    const modal = await screen.findByRole("dialog", { name: /工作室收支登记/ });
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, /房租/);
    await ui.type(within(modal).getByLabelText("金额"), "100");
    let finish!: (value: Awaited<ReturnType<typeof poolsApi.overview>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof poolsApi.overview>>>((resolve) => { finish = resolve; });
    vi.mocked(poolsApi.overview).mockReturnValueOnce(pending);
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    await waitFor(() => expect(within(modal).getByRole("button", { name: "登记入账" })).toBeDisabled());
    await act(async () => { finish({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" }); await pending; });
    await waitFor(() => expect(poolsApi.overview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(modal).getByRole("button", { name: "登记入账" })).toBeEnabled());
    await ui.click(within(modal).getByRole("button", { name: "登记入账" }));
    expect(await within(modal).findByText("资金账户已不可用，请重新选择")).toBeInTheDocument();
    expect(cashflowsApi.create).not.toHaveBeenCalled();
  });
  it.each([
    { tab: "总览", open: "划转", dialog: "资金账户划转", submit: "确认划转" },
    { tab: "押金", open: "新增占用", dialog: "新增押金占用", submit: "确认占用" },
    { tab: "对账", open: "新增对账", dialog: "新增资金对账", submit: "提交对账" },
  ])("$dialog 弹窗打开时账户重载不得提交", async ({ tab, open, dialog, submit }) => {
    const view = renderLight(<FinancePage active />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    if (tab !== "总览") await ui.click(screen.getByRole("tab", { name: tab }));
    await ui.click(await screen.findByRole("button", { name: open }, { timeout: 10_000 }));
    const modal = await screen.findByRole("dialog", { name: dialog }, { timeout: 10_000 });
    if (tab === "对账") {
      vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "100.00" });
      await within(modal).findByRole("combobox", { name: "资金账户" }, { timeout: 10_000 });
      await pickSelect(modal, 0, /经营主池/);
      await waitFor(() => expect(within(modal).getByRole("button", { name: submit })).toBeEnabled());
    }
    let finish!: (value: Awaited<ReturnType<typeof poolsApi.overview>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof poolsApi.overview>>>((resolve) => { finish = resolve; });
    vi.mocked(poolsApi.overview).mockReturnValueOnce(pending);
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    await waitFor(() => expect(within(modal).getByRole("button", { name: submit })).toBeDisabled());
    await act(async () => { finish({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" }); await pending; });
    await waitFor(() => expect(within(modal).getByRole("button", { name: submit })).toBeEnabled());
  });
  it("划转账户刷新后不可见时不能提交旧账户", async () => {
    const view = renderLight(<FinancePage active />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const modal = await screen.findByRole("dialog", { name: "资金账户划转" });
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, /押金池/);
    await ui.type(within(modal).getByLabelText("划转金额"), "100");
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" });
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    await waitFor(() => expect(poolsApi.overview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(modal).getByRole("button", { name: "确认划转" })).toBeEnabled());
    await ui.click(within(modal).getByRole("button", { name: "确认划转" }));
    await waitFor(() => expect(within(modal).getAllByText("资金账户已不可用，请重新选择")).toHaveLength(2));
    expect(transfersApi.create).not.toHaveBeenCalled();
  });
  it("划转时选择不同账户并确认金额，资金从经营主池转入押金池", async () => {
    vi.mocked(transfersApi.create).mockResolvedValue({ transfer_id: "TRF-POOL" } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const modal = await screen.findByRole("dialog", { name: "资金账户划转" });
    await pickSelect(modal, 0, /经营主池/);
    await ui.click(modal.querySelectorAll(".ant-select-selector")[1]);
    const dropdown = document.querySelectorAll<HTMLElement>(".ant-select-dropdown")[1];
    expect(await within(dropdown).findByTitle("经营主池")).toHaveClass("ant-select-item-option-disabled");
    await ui.click(within(dropdown).getByTitle("押金池"));
    const amount = within(modal).getByLabelText("划转金额");
    await ui.type(amount, "0.00");
    await ui.click(within(modal).getByRole("button", { name: "确认划转" }));
    expect(await within(modal).findByText("划转金额必须大于 0")).toBeVisible();
    expect(transfersApi.create).not.toHaveBeenCalled();
    await ui.clear(amount);
    await ui.type(amount, "35.50");
    await ui.click(within(modal).getByRole("button", { name: "确认划转" }));
    await waitFor(() => expect(transfersApi.create).toHaveBeenCalledWith(
      expect.objectContaining({ source_pool_id: 1, target_pool_id: 2, amount: "35.50" }), expect.any(String)));
  });

  it.each(["划转", "工作室"]) ("%s 表单中已选账户停用后不得提交", async (kind) => {
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : code === "STUDIO_EXPENSE_ITEM" ? [{ value: "房租", label: "房租" }] : [] }) as never);
    const view = renderLight(<FinancePage active />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    if (kind === "工作室") await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    await ui.click(screen.getByRole("button", { name: kind === "划转" ? "划转" : "记一笔" }));
    const modal = await screen.findByRole("dialog", { name: kind === "划转" ? "资金账户划转" : /工作室收支登记/ });
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, kind === "划转" ? /押金池/ : /房租/);
    await ui.type(within(modal).getByLabelText(kind === "划转" ? "划转金额" : "金额"), "100");
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ items: pools.map((pool) => ({ ...balance, pool_id: pool.id, pool_code: pool.code, pool_name: pool.name, status: pool.id === 1 ? "DISABLED" : "ACTIVE", is_default: false, note: null })), available: "1400", deposit_held: "200", ...overviewMetrics("0"), total_funds: "1600" });
    view.rerender(<FinancePage active={false} />);
    view.rerender(<FinancePage active />);
    await waitFor(() => expect(poolsApi.overview).toHaveBeenCalledTimes(2));
    const submit = within(modal).getByRole("button", { name: kind === "划转" ? "确认划转" : "登记入账" });
    await waitFor(() => expect(submit).toBeEnabled());
    await ui.click(submit);
    expect(await within(modal).findByText("资金账户已不可用，请重新选择")).toBeInTheDocument();
    expect(kind === "划转" ? transfersApi.create : cashflowsApi.create).not.toHaveBeenCalled();
  });
  it.each(["划转", "工作室"]) ("%s 表单中的停用账户不可选", async (kind) => {
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [] }) as never);
    const choices = [...pools, { ...pools[0], id: 3, code: "POOL-C", name: "备用账户" }];
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({
      items: choices.map(pool => ({ ...balance, pool_id: pool.id, pool_code: pool.code, pool_name: pool.name,
        status: pool.id === 1 ? "DISABLED" : "ACTIVE", is_default: false, note: null })),
      available: "2100", deposit_held: "300", ...overviewMetrics("0"), total_funds: "2400",
    });
    renderLight(<FinancePage />, { user: "admin" });
    expect(await screen.findByRole("cell", { name: /经营主池/ })).toBeInTheDocument();
    if (kind === "工作室") await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    await ui.click(screen.getByRole("button", { name: kind === "划转" ? "划转" : "记一笔" }));
    const modal = await screen.findByRole("dialog", { name: kind === "划转" ? "资金账户划转" : /工作室收支登记/ });
    await ui.click(modal.querySelector(".ant-select-selector")!);
    const option = await screen.findByTitle(kind === "划转" ? "经营主池（已停用）" : "经营主池");
    if (kind === "划转") expect(option.closest(".ant-select-dropdown")?.querySelectorAll(".ant-select-item-option").item(2)).toBe(option);
    expect(option).toHaveClass("ant-select-item-option-disabled");
  });
  it("资金账户与总览汇总一起刷新", async () => {
    vi.mocked(poolsApi.overview).mockResolvedValueOnce({ items: [{ ...balance, pool_id: 1, pool_code: "A", pool_name: "账户", status: "ACTIVE", is_default: false, note: null, available: "10.00" }], available: "10.00", deposit_held: "2.00", ...overviewMetrics("3.00"), total_funds: "15.00" } as never)
      .mockResolvedValueOnce({ items: [{ ...balance, pool_id: 1, pool_code: "A", pool_name: "账户", status: "ACTIVE", is_default: false, note: null, available: "20.00" }], available: "20.00", deposit_held: "2.00", ...overviewMetrics("3.00"), total_funds: "25.00" } as never);
    const { result } = renderHook(() => usePoolResources());
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.balances[1].available).toBe("10.00");
    expect(result.current.overview?.total_funds).toBe("15.00");
    await act(async () => { await result.current.loadPools(); });
    expect(result.current.balances[1].available).toBe("20.00");
    expect(result.current.overview?.total_funds).toBe("25.00");
  });
  it("员工目录后台刷新期间资金操作不可提交", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /^划转$/ }));
    const dialog = await screen.findByRole("dialog", { name: "资金账户划转" });
    const submit = within(dialog).getByRole("button", { name: "确认划转" });
    await waitFor(() => expect(submit).toBeEnabled());
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockReturnValueOnce(pending);
    act(() => notifyReferenceDataChanged("employees"));
    await waitFor(() => expect(submit).toBeDisabled());
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it("资金表单提示员工目录加载失败并可重试", async () => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工服务不可用")).mockReturnValueOnce(pending);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /^划转$/ }));
    const dialog = await screen.findByRole("dialog", { name: "资金账户划转" });
    expect(await within(dialog).findByText(/员工目录加载失败/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "确认划转" })).toBeDisabled();
    await ui.click(within(dialog).getByRole("button", { name: "重新加载" }));
    expect(within(dialog).getByRole("button", { name: "确认划转" })).toBeDisabled();
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(within(dialog).queryByText(/员工目录加载失败/)).toBeNull());
    expect(within(dialog).getByRole("button", { name: "确认划转" })).toBeEnabled();
    expect(employeesApi.list).toHaveBeenCalledTimes(2);
  });

  it("押金和对账切页时丢弃旧请求，修改每页条数回到第一页", async () => {
    let finishDeposits!: (value: Awaited<ReturnType<typeof depositsApi.page>>) => void;
    let finishReconciliations!: (value: Awaited<ReturnType<typeof reconciliationsApi.page>>) => void;
    const oldDeposits = new Promise<Awaited<ReturnType<typeof depositsApi.page>>>((resolve) => { finishDeposits = resolve; });
    const oldReconciliations = new Promise<Awaited<ReturnType<typeof reconciliationsApi.page>>>((resolve) => { finishReconciliations = resolve; });
    const reconciliation = { id: 1, pool_id: 1, reconciled_on: "2026-10-01", account_label: "账户", system_balance: "0", statement_balance: "0", difference: "0", status: "OPEN" };
    vi.mocked(depositsApi.page).mockReturnValueOnce(oldDeposits).mockImplementation(async ({ limit, offset }) => ({
      items: [{ ...deposits[0], id: offset + 1 }], total: 30, limit, offset,
    }));
    vi.mocked(reconciliationsApi.page).mockReturnValueOnce(oldReconciliations).mockImplementation(async ({ limit, offset }) => ({
      items: [{ ...reconciliation, id: offset + 1 }], total: 30, limit, offset,
    }));
    const { result } = renderHook(() => ({ deposits: useDepositResources(), reconciliations: useReconciliationResources() }));
    act(() => { void result.current.deposits.loadDeposits(); void result.current.reconciliations.loadReconciliations(); });
    act(() => { result.current.deposits.setDepositsPage(2, 10); result.current.reconciliations.setReconciliationsPage(2, 10); });
    await waitFor(() => {
      expect(result.current.deposits.deposits[0]?.id).toBe(11);
      expect(result.current.reconciliations.reconciliations[0]?.id).toBe(11);
    });
    await act(async () => {
      finishDeposits({ items: [{ ...deposits[0], id: 99 }], total: 30, limit: 10, offset: 0 });
      finishReconciliations({ items: [{ ...reconciliation, id: 99 }], total: 30, limit: 10, offset: 0 });
      await Promise.all([oldDeposits, oldReconciliations]);
    });
    expect(result.current.deposits.deposits[0]?.id).toBe(11);
    expect(result.current.reconciliations.reconciliations[0]?.id).toBe(11);
    act(() => { result.current.deposits.setDepositsPage(2, 20); result.current.reconciliations.setReconciliationsPage(2, 20); });
    await waitFor(() => {
      expect(result.current.deposits.depositsPaging).toMatchObject({ page: 1, pageSize: 20 });
      expect(result.current.reconciliations.reconciliationsPaging).toMatchObject({ page: 1, pageSize: 20 });
      expect(depositsApi.page).toHaveBeenLastCalledWith({ limit: 20, offset: 0 });
      expect(reconciliationsApi.page).toHaveBeenLastCalledWith({ limit: 20, offset: 0 });
    });
  });

  it("末页记录减少后押金和对账回到有效页", async () => {
    let total = 11;
    const reconciliation = { id: 1, pool_id: 1, reconciled_on: "2026-10-01", account_label: "账户", system_balance: "0", statement_balance: "0", difference: "0", status: "OPEN" };
    vi.mocked(depositsApi.page).mockImplementation(async ({ limit, offset }) => ({
      items: offset < total ? [deposits[0]] : [], total, limit, offset,
    }));
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ limit, offset }) => ({
      items: offset < total ? [reconciliation] : [], total, limit, offset,
    }));
    const { result } = renderHook(() => ({ deposits: useDepositResources(), reconciliations: useReconciliationResources() }));
    await act(async () => { await Promise.all([result.current.deposits.loadDeposits(), result.current.reconciliations.loadReconciliations()]); });
    act(() => { result.current.deposits.setDepositsPage(2, 10); result.current.reconciliations.setReconciliationsPage(2, 10); });
    await waitFor(() => expect(result.current.deposits.depositsReady && result.current.reconciliations.reconciliationsReady).toBe(true));
    total = 10;
    await act(async () => { await Promise.all([result.current.deposits.loadDeposits(), result.current.reconciliations.loadReconciliations()]); });
    expect(result.current.deposits.depositsPaging.page).toBe(1);
    expect(result.current.reconciliations.reconciliationsPaging.page).toBe(1);
    expect(result.current.deposits.deposits).toHaveLength(1);
    expect(result.current.reconciliations.reconciliations).toHaveLength(1);
  });
  it("押金和对账翻页读取服务端下一页", async () => {
    const first = [
      { ...deposits[0], id: 100, counterparty_id: 301, counterparty_no: null },
      ...Array.from({ length: 9 }, (_, index) => ({ ...deposits[0], id: 101 + index })),
    ];
    const second = { ...deposits[0], id: 200, counterparty_id: 888, counterparty_no: "CP0082" };
    vi.mocked(depositsApi.page).mockImplementation(async ({ limit, offset }) => ({
      items: offset ? [second] : first, total: 11, limit, offset,
      totals: { paid: "5500.00", held: "3300.00", returned: "2100.00", lost: "100.00" },
    }));
    const reconciliation = { id: 1, pool_id: 1, reconciled_on: "2026-10-01", account_label: "第一页账户", system_balance: "0", statement_balance: "0", difference: "0", status: "OPEN" };
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ limit, offset }) => ({
      items: offset ? [{ ...reconciliation, id: 99, account_label: "第二页账户" }] : Array.from({ length: 10 }, (_, index) => ({ ...reconciliation, id: index + 1 })),
      total: 11, limit, offset,
    }));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await screen.findAllByText("CP0016");
    expect(screen.getByText("#301")).toBeInTheDocument();
    const checkTotals = () => {
      const stats = within(screen.getByText("押金总额").closest(".ui-stat-row") as HTMLElement);
      for (const amount of ["5,500.00", "3,300.00", "2,100.00", "100.00"]) expect(stats.getByText(amount)).toBeVisible();
      expect(stats.getAllByRole("button")).toEqual([stats.getByRole("button", { name: /剩余占用/ })]);
    };
    checkTotals();
    const next = document.querySelector(".ant-pagination-next");
    expect(next).not.toBeNull();
    await ui.click(next!);
    expect(await screen.findByText("CP0082")).toBeInTheDocument();
    checkTotals();
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await screen.findAllByText("第一页账户");
    const reconciliationNext = screen.getByRole("tabpanel").querySelector(".ant-pagination-next");
    expect(reconciliationNext).not.toBeNull();
    await ui.click(reconciliationNext!);
    expect(await screen.findByText("第二页账户")).toBeInTheDocument();
  });
  it.each(["新增", "编辑", "删除"])("工作室收支%s后刷新资金明细和账户余额", async (action) => {
    let changed = false;
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "STUDIO_EXPENSE_ITEM" ? [{ value: "房租", label: "房租" }] : code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [] }) as never);
    const studioFlow = { id: 51, revision: "studio-v1", flow_no: "STUDIO-51", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "100.00", source_type: "MANUAL", source: "MANUAL", ledger_type: "STUDIO", accounting_attribute: "OPERATING_EXPENSE", is_reversed: false };
    vi.mocked(studioExpensesApi.summary).mockImplementation(async () => studioExpenseSummary(changed ? [] : [studioFlow] as never));
    const balanceAfterWrite = action === "删除" ? "1700.00" : "1500.00";
    vi.mocked(cashflowsApi.list).mockImplementation(async () => {
      if (action === "删除") return cashflowPage(changed ? [] : [studioFlow]);
      return changed ? cashflowPage([{ ...studioFlow, flow_no: "UPDATED-FLOW" }]) : cashflowPage(cashflows);
    });
    vi.mocked(poolsApi.balances).mockImplementation(async () => poolBalancesResponse(
      pools.map((pool) => ({ ...balance, pool_id: pool.id, pool_code: pool.code })),
      { pool_count: 2, cash_balance: changed ? balanceAfterWrite : "1600.00", available: changed ? balanceAfterWrite : "1600.00", deposit_held: "200.00" },
    ));
    vi.mocked(cashflowsApi.update).mockImplementation(async () => { changed = true; return studioFlow as never; });
    vi.mocked(cashflowsApi.create).mockImplementation(async () => { changed = true; return studioFlow as never; });
    vi.mocked(cashflowsApi.remove).mockImplementation(async () => { changed = true; });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    const row = (await screen.findByText("STUDIO-51")).closest("tr") as HTMLElement;
    if (action === "新增") {
      await ui.click(screen.getByRole("button", { name: "记一笔" }));
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await pickSelect(modal, 0, /经营主池/);
      await pickSelect(modal, 1, /房租/);
      await ui.type(within(modal).getByLabelText("金额"), "100");
      await ui.click(within(modal).getByRole("button", { name: "登记入账" }));
    } else {
      await ui.click(within(row).getByRole("button", { name: action }));
      if (action === "编辑") await ui.click(await screen.findByRole("button", { name: "保存修改" }));
      else {
        const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
        await ui.click(within(modal).getByRole("button", { name: "确认删除" }));
      }
    }
    await waitFor(() => expect(changed).toBe(true));
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    if (action === "删除") expect(await screen.findByText("没有符合条件的资金流水，请调整筛选条件")).toBeInTheDocument();
    else expect(await screen.findByText("UPDATED-FLOW")).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    await waitFor(() => expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent(action === "删除" ? "1,700.00" : "1,500.00"));
  });
  it("PC 工作室运营默认全部期间，切换后保留资金明细的上期筛选", async () => {
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [] }) as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.click(await screen.findByRole("button", { name: "上期" }, { timeout: 5000 }));
    const previous = previousReportPeriod();
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previous.from, occurred_to: previous.to }), expect.any(AbortSignal)));
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: undefined, occurred_to: undefined })), { timeout: 5000 });
    await ui.click(await screen.findByRole("button", { name: "上期" }, { timeout: 5000 }));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previous.from, occurred_to: previous.to })));
    await ui.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: undefined, occurred_to: undefined })));
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previous.from, occurred_to: previous.to }), expect.any(AbortSignal)));
  });

  it("资金账户列表按列表字段配置排序", async () => {
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "FUND_POOLS",
      label: "资金中心·资金账户",
      columns: [
        { key: "available", label: "可用余额", locked: false, is_visible: true, sort_order: 0 },
        { key: "pool_code", label: "资金账户", locked: false, is_visible: true, sort_order: 10 },
      ],
    }]);

    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    const headers = Array.from(document.querySelectorAll(".ant-table-thead tr:first-child th"))
      .map((header) => header.textContent?.trim())
      .filter(Boolean);
    expect(headers[0]).toBe("可用余额");
  });

  it("资金账户请求较慢时，押金与对账仍可同时开始加载", async () => {
    let releasePools!: (value: typeof pools) => void;
    let depositsStarted = false;
    let reconciliationsStarted = false;
    const releaseWhenBothStart = () => {
      if (depositsStarted && reconciliationsStarted) releasePools(pools);
    };
    vi.mocked(poolsApi.list).mockImplementationOnce(() => new Promise((resolve) => { releasePools = resolve; }));
    vi.mocked(depositRows).mockImplementationOnce(async () => {
      depositsStarted = true;
      releaseWhenBothStart();
      return deposits;
    });
    vi.mocked(reconciliationRows).mockImplementationOnce(async () => {
      reconciliationsStarted = true;
      releaseWhenBothStart();
      return [];
    });
    renderLight(<FinancePage />, { user: "admin" });
    expect(depositsApi.page).not.toHaveBeenCalled();
    expect(reconciliationsApi.page).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await waitFor(() => expect(depositsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    expect(await screen.findByRole("cell", { name: /经营主池/ }, { timeout: 1500 })).toBeInTheDocument();
    expect(screen.getAllByText("700.00").length).toBeGreaterThanOrEqual(1);
  });

  it("押金和对账尚未完成时，资金总览先显示余额并允许划转", async () => {
    let finishDeposits!: (value: Awaited<ReturnType<typeof depositRows>>) => void;
    let finishReconciliations!: (value: Awaited<ReturnType<typeof reconciliationRows>>) => void;
    const pendingDeposits = new Promise<Awaited<ReturnType<typeof depositRows>>>((resolve) => { finishDeposits = resolve; });
    const pendingReconciliations = new Promise<Awaited<ReturnType<typeof reconciliationRows>>>((resolve) => { finishReconciliations = resolve; });
    vi.mocked(depositRows).mockReturnValueOnce(pendingDeposits);
    vi.mocked(reconciliationRows).mockReturnValueOnce(pendingReconciliations);
    renderLight(<FinancePage />, { user: "admin" });

    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await waitFor(() => expect(depositsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "总览" }));

    try {
      await waitFor(() => expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("1,400.00"));
      expect(screen.getByRole("cell", { name: "经营主池" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled();
    } finally {
      await act(async () => {
        finishDeposits(deposits);
        finishReconciliations([]);
        await Promise.all([pendingDeposits, pendingReconciliations]);
      });
    }
  });

  it.each(["押金", "对账"])("%s列表加载失败时，已成功的资金总览仍可用", async (kind) => {
    if (kind === "押金") vi.mocked(depositRows).mockRejectedValueOnce(new Error("押金加载失败"));
    else vi.mocked(reconciliationRows).mockRejectedValueOnce(new Error("对账加载失败"));
    renderLight(<FinancePage />, { user: "admin" });

    await ui.click(screen.getByRole("tab", { name: kind }));
    expect(await screen.findByRole("alert")).toHaveTextContent(`${kind}加载失败`);
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await waitFor(() => expect(screen.getByText("总收入").parentElement).toHaveTextContent("800.00"));
    expect(screen.getByRole("searchbox", { name: "流水搜索" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "上期" })).toBeEnabled();
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("1,400.00");
    expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled();
  });

  // FE-228：资金账户失败时禁用划转，且不等待其他资源即可展示错误。
  it("账户读取失败时，无需等押金列表即可提示总览不可用", async () => {
    let finishDeposits!: (value: Awaited<ReturnType<typeof depositRows>>) => void;
    const pendingDeposits = new Promise<Awaited<ReturnType<typeof depositRows>>>((resolve) => { finishDeposits = resolve; });
    vi.mocked(poolsApi.list).mockRejectedValueOnce(new Error("账户加载失败"));
    vi.mocked(depositRows).mockReturnValueOnce(pendingDeposits);
    renderLight(<FinancePage />, { user: "admin" });

    try {
      await waitFor(() => expect(document.querySelector(".ant-alert")).toBeTruthy());
      expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
      expect(screen.getByRole("button", { name: /^划转$/ })).toBeDisabled();
    } finally {
      await act(async () => { finishDeposits(deposits); await pendingDeposits; });
    }
  });

  it("对账失败后可独立重试，不必等待正在加载的押金", async () => {
    let finishDeposits!: (value: Awaited<ReturnType<typeof depositRows>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof depositRows>>>((resolve) => { finishDeposits = resolve; });
    vi.mocked(depositRows).mockReturnValueOnce(pending);
    vi.mocked(reconciliationRows).mockRejectedValueOnce(new Error("对账加载失败"));
    renderLight(<FinancePage />, { user: "admin" });

    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await waitFor(() => expect(depositsApi.page).toHaveBeenCalledTimes(1));
    try {
      await ui.click(screen.getByRole("tab", { name: "对账" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("对账加载失败");
      expect(screen.getByRole("button", { name: "新增对账" })).toBeDisabled();
      await ui.click(screen.getByRole("button", { name: "重新加载" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "新增对账" })).toBeEnabled());
      expect(depositsApi.page).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finishDeposits(deposits); await pending; });
    }
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(await screen.findByText("CP0016")).toBeInTheDocument();
  });

  it.each(["对账", "资金明细", "工作室运营"])("账户重新加载时，%s不展示上次的账户名称", async (kind) => {
    let finishPools!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((resolve) => { finishPools = resolve; });
    vi.mocked(reconciliationRows).mockResolvedValue([
      { id: 31, pool_id: 1, reconciled_on: "2026-10-18", account_label: "测试对账账户", system_balance: "800.00", statement_balance: "800.00", difference: "0.00", status: "OPEN" },
    ]);
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({ code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [] }) as never);
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([{ id: 51, flow_no: "STUDIO-51", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "100.00", source_type: "MANUAL", source: "MANUAL", ledger_type: "STUDIO", accounting_attribute: "OPERATING_EXPENSE", is_reversed: false }] as never));
    const { rerender } = renderLight(<FinancePage active />, { user: "admin" });
    await waitFor(() => expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled());
    vi.mocked(poolsApi.list).mockReturnValueOnce(pending);
    rerender(<FinancePage active={false} />);
    rerender(<FinancePage active />);

    try {
      await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(2));
      await ui.click(screen.getByRole("tab", { name: kind }));
      const row = (await screen.findByText(kind === "对账" ? "测试对账账户" : kind === "工作室运营" ? "STUDIO-51" : "ZC00001")).closest("tr") as HTMLElement;
      expect(within(row).queryByText("经营主池")).not.toBeInTheDocument();
      expect(within(row).getByText("账户 1")).toBeInTheDocument();
    } finally {
      await act(async () => { finishPools(pools); await pending; });
    }
  });

  it("旧一轮资金请求晚返回时，不覆盖重新进入后的账户、押金和对账", async () => {
    let finishPools!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
    let finishDeposits!: (value: Awaited<ReturnType<typeof depositRows>>) => void;
    let finishReconciliations!: (value: Awaited<ReturnType<typeof reconciliationRows>>) => void;
    const oldPools = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((resolve) => { finishPools = resolve; });
    const oldDeposits = new Promise<Awaited<ReturnType<typeof depositRows>>>((resolve) => { finishDeposits = resolve; });
    const oldReconciliations = new Promise<Awaited<ReturnType<typeof reconciliationRows>>>((resolve) => { finishReconciliations = resolve; });
    const reconciliation = { id: 31, pool_id: 1, reconciled_on: "2026-10-18", account_label: "新对账账户", system_balance: "800.00", statement_balance: "800.00", difference: "0.00", status: "OPEN" };
    vi.mocked(poolsApi.list).mockReturnValueOnce(oldPools);
    vi.mocked(poolsApi.balances).mockResolvedValueOnce(poolBalancesResponse(
      [{ ...balance, pool_id: 1, pool_code: "POOL-A" }],
      { pool_count: 1, cash_balance: "9999.00", available: "9900.00", deposit_held: "99.00" },
    ));
    vi.mocked(depositRows).mockReturnValueOnce(oldDeposits);
    vi.mocked(reconciliationRows).mockResolvedValue([reconciliation]).mockReturnValueOnce(oldReconciliations);

    const { rerender } = renderLight(<FinancePage active />, { user: "admin" });
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await waitFor(() => expect(depositsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    rerender(<FinancePage active={false} />);
    rerender(<FinancePage active />);
    expect(await screen.findByRole("cell", { name: "经营主池" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled());

    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(await screen.findByText("CP0016")).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    expect(await screen.findByText("新对账账户")).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "总览" }));
    await act(async () => {
      finishPools([{ ...pools[0], name: "旧资金账户" }]);
      finishDeposits([{ ...deposits[0], counterparty_id: 888, counterparty_no: "CP0082" }]);
      finishReconciliations([{ ...reconciliation, account_label: "旧对账账户" }]);
      await Promise.all([oldPools, oldDeposits, oldReconciliations]);
    });
    expect(screen.getByRole("cell", { name: "经营主池" })).toBeInTheDocument();
    expect(screen.queryByText("旧资金账户")).not.toBeInTheDocument();
    expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("1,400.00");
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(await screen.findByText("CP0016")).toBeInTheDocument();
    expect(screen.queryByText("CP0082")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    expect(await screen.findByText("新对账账户")).toBeInTheDocument();
    expect(screen.queryByText("旧对账账户")).not.toBeInTheDocument();
  });

  it("资金预挂不查余额，首次激活等待接口时保留账户表头并禁用划转", async () => {
    let finish!: (value: Awaited<ReturnType<typeof poolsApi.overview>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof poolsApi.overview>>>(resolve => { finish = resolve; });
    vi.mocked(poolsApi.overview).mockReturnValueOnce(pending);
    const { rerender } = renderLight(<FinancePage active={false} />, { user: "admin" });
    expect(poolsApi.overview).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "资金账户" })).toBeNull();
    rerender(<FinancePage active />);
    const accounts = await screen.findByRole("region", { name: "资金账户" });
    expect(within(accounts).getByRole("button", { name: "划转" })).toBeDisabled();
    await act(async () => {
      finish({ items: [], available: "0", deposit_held: "0", ...overviewMetrics("0"), total_funds: "0" });
      await pending;
    });
    expect(await within(accounts).findByText("暂无可见资金账户")).toBeVisible();
    expect(poolsApi.overview).toHaveBeenCalledTimes(1);
  });

  it("旧一轮加载完成时，新一轮未完成不能提前启用划转", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
    let finishNew!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((resolve) => { finishOld = resolve; });
    const newRequest = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((resolve) => { finishNew = resolve; });
    vi.mocked(poolsApi.list).mockReturnValueOnce(oldRequest).mockReturnValueOnce(newRequest);
    const { rerender } = renderLight(<FinancePage active />, { user: "admin" });
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(1));
    rerender(<FinancePage active={false} />);
    rerender(<FinancePage active />);
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(2));
    await act(async () => { finishOld(pools); await oldRequest; });
    expect(screen.getByRole("button", { name: /^划转$/ })).toBeDisabled();
    await act(async () => { finishNew(pools); await newRequest; });
    await waitFor(() => expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled());
  });

  it("旧一轮加载失败不能覆盖已成功的新一轮", async () => {
    let failOld!: (reason: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((_resolve, reject) => { failOld = reject; });
    vi.mocked(poolsApi.list).mockReturnValueOnce(oldRequest);
    const { rerender } = renderLight(<FinancePage active />, { user: "admin" });
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(1));
    rerender(<FinancePage active={false} />);
    rerender(<FinancePage active />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled());
    await act(async () => { failOld(new Error("旧请求失败")); await oldRequest.catch(() => undefined); });
    expect(screen.queryByText("旧请求失败")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^划转$/ })).toBeEnabled();
  });

  it("押金失败后可独立重试，不必等待正在加载的对账", async () => {
    let finish!: (value: Awaited<ReturnType<typeof reconciliationRows>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof reconciliationRows>>>((resolve) => { finish = resolve; });
    vi.mocked(depositRows).mockRejectedValueOnce(new Error("押金加载失败"));
    vi.mocked(reconciliationRows).mockReturnValueOnce(pending);
    renderLight(<FinancePage />, { user: "admin" });

    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await waitFor(() => expect(reconciliationsApi.page).toHaveBeenCalledTimes(1));
    try {
      await ui.click(screen.getByRole("tab", { name: "押金" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("押金加载失败");
      expect(screen.getByRole("button", { name: "新增占用" })).toBeDisabled();
      await ui.click(screen.getByRole("button", { name: "重新加载" }));
      expect(await screen.findByText("CP0016")).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole("button", { name: "新增占用" })).toBeEnabled());
      expect(reconciliationsApi.page).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finish([]); await pending; });
    }
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "新增对账" })).toBeEnabled());
  });

  it("资金中心将工作室运营、对账和押金作为一级入口", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    expect(screen.getByRole("tab", { name: "总览" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "资金明细" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "工作室运营" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "对账" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "押金" })).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(screen.queryByRole("tab", { name: "全部明细" })).not.toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    expect(await screen.findByRole("button", { name: "记一笔" })).toBeInTheDocument();
  });

  it("P1/FE-244：资金总览数据失败时不显示零统计且禁用划转", async () => {
    vi.mocked(poolsApi.overview).mockRejectedValueOnce(new Error("资金总览读取失败"));
    renderLight(<FinancePage />, { user: "admin" });

    const overview = await screen.findByRole("tabpanel", { name: "总览" });
    expect(within(overview).queryByRole("heading", { name: /^总览$/ })).not.toBeInTheDocument();
    expect(await screen.findByText("资金总览读取失败")).toBeInTheDocument();
    expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("不可用");
    expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
    expect(screen.getByRole("button", { name: /^划转$/ })).toBeDisabled();
  });
});

// —— 原 FinancePage.write.test.tsx：同页同 mock 契约（METHODS 已取并集），
// 独立成文件只是让同样的 jsdom+antd 启动多付一次。
describe("FinancePage：资金写路径", () => {
  it("FE-049：允许提交超过转出账户余额的划转", async () => {
    vi.mocked(poolsApi.list).mockResolvedValueOnce([
      { id: 1, code: "POOL-A", name: "经营主池", status: "ACTIVE" },
      { id: 2, code: "POOL-B", name: "押金池", status: "ACTIVE" },
    ] as never);
  vi.mocked(poolsApi.balances).mockResolvedValue(poolBalancesResponse([
    { ...balance, pool_id: 1, pool_code: "POOL-A" },
    { ...balance, pool_id: 2, pool_code: "POOL-B" },
  ], { pool_count: 2, cash_balance: "1600.00", available: "1400.00", deposit_held: "200.00" }));
    vi.mocked(depositRows).mockResolvedValueOnce([] as never);
    vi.mocked(reconciliationRows).mockResolvedValueOnce([] as never);
    resolveMockOnce(vi.mocked(transfersApi.create), { transfer_id: "TRF-TEST" });
    renderLight(<FinancePage />, { user: "admin" });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await screen.findByRole("cell", { name: /经营主池/ });
    await user.click(await screen.findByRole("button", { name: /^划转$/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    const selectors = modal.querySelectorAll(".ant-select-selector");
    const choosePool = async (index: number, title: RegExp) => {
      await user.click(selectors[index]);
      const dropdowns = document.querySelectorAll(".ant-select-dropdown");
      const currentDropdown = dropdowns[dropdowns.length - 1] as HTMLElement;
      await user.click(await within(currentDropdown).findByTitle(title));
    };
    await choosePool(0, /经营主池/);
    await choosePool(1, /押金池/);
    await user.type(within(modal).getByLabelText("划转金额"), "900.01");
    await user.click(screen.getByRole("button", { name: /确认划转/ }));

    await waitFor(() => expect(transfersApi.create).toHaveBeenCalledWith(expect.objectContaining({
      source_pool_id: 1,
      target_pool_id: 2,
      amount: "900.01",
    }), expect.any(String)));
  });

  it("划转完成后刷新总览指标和账户明细", async () => {
    vi.mocked(poolsApi.overview)
      .mockResolvedValueOnce({ items: pools.map((pool) => ({ ...balance, pool_id: pool.id, pool_code: pool.code, pool_name: pool.name, status: pool.status, is_default: false, note: null, income: "700.00", expense: "0.00", cash_balance: "700.00" })), available: "1400.00", deposit_held: "200.00", ...overviewMetrics("300.00"), total_funds: "1900.00" })
      .mockResolvedValue({ items: pools.map((pool) => ({ ...balance, pool_id: pool.id, pool_code: pool.code, pool_name: pool.name, status: pool.status, is_default: false, note: null, income: pool.id === 1 ? "700.00" : "800.00", expense: pool.id === 1 ? "100.00" : "0.00", cash_balance: pool.id === 1 ? "600.00" : "800.00", available: pool.id === 1 ? "600.00" : "800.00" })), available: "1400.00", deposit_held: "200.00", ...overviewMetrics("300.00"), total_funds: "1900.00" });
    resolveMockOnce(vi.mocked(transfersApi.create), { transfer_id: "TRF-REFRESH" });
    renderLight(<FinancePage />, { user: "admin" });
    await waitFor(() => expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("1,900.00"));
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const modal = await screen.findByRole("dialog", { name: "资金账户划转" });
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, /押金池/);
    await ui.type(within(modal).getByLabelText("划转金额"), "100");
    await ui.click(within(modal).getByRole("button", { name: "确认划转" }));
    await waitFor(() => expect(within(screen.getByRole("row", { name: /经营主池/ })).getByText("600.00")).toBeInTheDocument());
    expect(screen.getByText("资金总额").closest(".ui-stat")).toHaveTextContent("1,900.00");
    expect(screen.getByText("可用余额", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("1,400.00");
  });

  it("划转请求进行中不能关闭并重开表单", async () => {
    const notice = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    onTestFinished(() => notice.mockRestore());
    let finish!: () => void;
    const pending = new Promise<never>((resolve) => { finish = () => resolve(undefined as never); });
    vi.mocked(transfersApi.create).mockReset().mockReturnValueOnce(pending);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("button", { name: "划转" }));
    const modal = await screen.findByRole("dialog", { name: "资金账户划转" });
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, /押金池/);
    const preview = within(modal).getByRole("region", { name: "划转预览" });
    const swap = within(modal).getByRole("button", { name: "互换转出和转入账户" });
    await ui.click(swap);
    expect(preview).toHaveTextContent(/转出.*押金池.*转入.*经营主池/);
    await ui.click(swap);
    const amount = within(modal).getByLabelText("划转金额");
    await ui.type(amount, "700.01");
    expect(preview).toHaveTextContent("转出账户可用余额不足");
    expect(preview).toHaveTextContent("预计可用 ¥-0.01");
    expect(within(modal).getByRole("button", { name: "确认划转" })).toBeEnabled();
    await ui.clear(amount);
    await ui.type(within(modal).getByLabelText("划转金额"), "20.00");
    await ui.click(within(modal).getByRole("button", { name: "确认划转" }));
    try {
      await waitFor(() => expect(transfersApi.create).toHaveBeenCalled());
      expect(within(modal).getByLabelText("划转金额")).toBeDisabled();
      expect(within(modal).queryByRole("button", { name: "Close" })).toBeNull();
      await ui.keyboard("{Escape}");
      expect(within(modal).getByLabelText("划转金额")).toHaveValue("20.00");
    } finally {
      await act(async () => { finish(); await pending; });
    }
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
    expect(notice).toHaveBeenLastCalledWith("资金账户划转已登记：经营主池 → 押金池，¥20.00");
  });

});

it("押金首屏返回前不排队预热其他页签，空结果也恢复预热", async ({ onTestFinished }) => {
  const idle = vi.fn(() => 1);
  vi.stubGlobal("requestIdleCallback", idle);
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  onTestFinished(() => { vi.unstubAllGlobals(); });
  let finish!: (data: Awaited<ReturnType<typeof depositsApi.page>>) => void;
  vi.mocked(depositsApi.page).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  renderLight(<FinancePage initialFundsTab="deposits" />, { user: "admin" });
  await waitFor(() => expect(depositsApi.page).toHaveBeenCalled());
  expect(idle).not.toHaveBeenCalled();
  await act(async () => finish({ items: [], total: 0, limit: 10, offset: 0 }));
  await waitFor(() => expect(idle).toHaveBeenCalled());
});
