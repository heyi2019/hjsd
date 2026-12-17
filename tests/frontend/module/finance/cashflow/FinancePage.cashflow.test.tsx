import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { cashflowPage } from "@fixtures/shared/api/api-responses";
import { cashflows, PeriodReadyProbe, ui } from "@fixtures/finance/financePageSetup";
import { FinancePage } from "@/finance/FinancePage";
import { useFinanceResources } from "@/finance/controller/useFinanceResources";
import { useCashflowResources } from "@/finance/cashflow/useCashflowResources";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { OPTION_SET_SEED } from "@fixtures/shared/seeds/optionSetsSeed";
import { previousReportPeriod } from "@/shared/lib/reportPeriod";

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

function mockMobileLayout() {
  const media = window.matchMedia("");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.includes("max-width: 640px"),
  }));
}

describe("FinancePage：资金流水", () => {
  it("筛选无流水时说明当前条件并能清空筛选恢复列表", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) =>
      params?.keyword ? cashflowPage([]) : cashflowPage([cashflows[0]]));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    await ui.type(screen.getByLabelText("流水搜索"), "无匹配流水");
    expect(await screen.findByText("没有符合条件的资金流水，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空资金流水筛选条件" }));
    expect(await screen.findByText("ZC00001")).toBeVisible();
    expect(screen.getByLabelText("流水搜索")).toHaveValue("");
  });
  it("资金流水卸载后旧刷新回调不再发起请求", async () => {
    vi.mocked(cashflowsApi.list).mockClear();
    const { result, unmount } = renderHook(() => useCashflowResources(false, { period: null } as never));
    const reload = result.current.fetchCashflows;
    unmount();
    await act(async () => { await reload(); });
    expect(cashflowsApi.list).not.toHaveBeenCalled();
  });
  it("资金明细按收支方向展示工作室科目并按共用编码筛选", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      ...OPTION_SET_SEED.filter(set => !["STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM"].includes(set.code)),
      { code: "STUDIO_EXPENSE_ITEM", options: [{ value: "rent", label: "房租支出" }] },
      { code: "STUDIO_INCOME_ITEM", options: [{ value: "rent", label: "转租收入" }] },
    ] } as never);
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], ledger_type: "STUDIO", source_type: "MANUAL", flow_no: "ZC00801", category: "rent", direction: "OUT" },
      { ...cashflows[1], ledger_type: "STUDIO", source_type: "MANUAL", flow_no: "SR00802", category: "rent", direction: "IN" },
    ]));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const expenseRow = (await screen.findByText("ZC00801")).closest("tr");
    await waitFor(() => expect(expenseRow).toHaveTextContent("房租支出"));
    expect(screen.getByText("SR00802").closest("tr")).toHaveTextContent("转租收入");
    await ui.click(screen.getByRole("combobox", { name: "流水中类别筛选" }));
    await ui.click(await screen.findByText("房租支出 / 转租收入"));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: "rent" })));
  });

  it("分期取消退款显示退款类别及来源", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], flow_no: "ZC-REFUND", category: "REFUND", accounting_attribute: "REFUND", source: "INSTALLMENT", source_type: "INSTALLMENT", direction: "OUT" },
    ]));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = (await screen.findByText("ZC-REFUND")).closest("tr") as HTMLElement;
    expect(within(row).getAllByText("退款")).toHaveLength(2);
    expect(within(row).getByText("分期退款")).toBeInTheDocument();
  });

  it("手机资金明细直接显示收支金额，展开后可查看流水备注", async () => {
    mockMobileLayout();
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], order_id: 42, order_no: "HS0042", note: "平台核账凭证" },
    ]));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=cashflows"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const panel = screen.getByRole("tabpanel", { name: "资金明细" });
    const orderLink = await within(panel).findByRole("link", { name: "HS0042" });
    expect(orderLink).toHaveAttribute("href", "/business/ledger/42");
    const filter = within(panel).getByRole("button", { name: /^筛选/ });
    expect(within(panel).getByRole("searchbox", { name: "流水搜索" })).toBeVisible();
    expect(within(panel).queryAllByRole("button", { name: /^(本期|上期|全部)$/ })).toHaveLength(0);
    await ui.click(filter);
    for (const preset of ["本期", "上期", "全部"]) {
      expect(within(panel).getByRole("button", { name: preset })).toBeVisible();
    }
    await ui.click(filter);
    expect(within(panel).queryByRole("button", { name: "上期" })).not.toBeInTheDocument();
    const record = within(orderLink.closest("tr")!);
    expect(record.getByText("买入支出")).toBeVisible();
    expect(record.getByText("经营主池")).toBeVisible();
    expect(record.getByText("500.00").parentElement).toHaveTextContent("-¥500.00");
    expect(record.queryByText("ZC00001")).not.toBeInTheDocument();
    await ui.click(record.getByRole("button", { name: "展开详情" }));
    expect(record.getByText("ZC00001")).toBeVisible();
    expect(record.getByRole("button", { name: "复制流水号" })).toBeEnabled();
    expect(record.getByRole("button", { name: "复制关联订单号" })).toBeEnabled();
    expect(record.getByText("平台核账凭证")).toBeVisible();
    await ui.click(record.getByRole("button", { name: "收起详情" }));
    expect(record.queryByText("平台核账凭证")).not.toBeInTheDocument();
  });

  it("手机资金流水的收支符号和复制入口遵循隐藏列配置", async () => {
    mockMobileLayout();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "CASHFLOW", label: "资金流水",
      columns: ["flow_no", "order_no", "direction", "pool_name"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })),
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const panel = within(screen.getByRole("tabpanel", { name: "资金明细" }));
    const row = await panel.findByRole("row", { name: /买入/ });
    expect(row).toHaveTextContent("¥500.00");
    expect(row).not.toHaveTextContent(/支出|[+-]¥|经营主池|HS0001/);
    await ui.click(within(row).getByRole("button", { name: "展开详情" }));
    expect(row).toHaveTextContent("回收成本");
    expect(row).not.toHaveTextContent(/ZC00001|HS0001|经营主池/);
    expect(within(row).queryByRole("button", { name: /复制/ })).not.toBeInTheDocument();
  });

  it("手机资金明细仅保留流水号时仍可直接复制", async () => {
    mockMobileLayout();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "CASHFLOW", label: "资金流水",
      columns: ["ledger_type", "pool_name", "order_no", "occurred_on", "occurred_at", "category",
        "accounting_attribute", "direction", "amount", "source", "operator", "note"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })),
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = await screen.findByRole("row", { name: /ZC00001/ });
    expect(within(row).getByRole("button", { name: "复制流水号" })).toBeEnabled();
    expect(within(row).queryByRole("button", { name: "展开详情" })).not.toBeInTheDocument();
  });

  it("进入总览不请求流水，打开资金明细后才加载", async () => {
    renderLight(<><PeriodReadyProbe /><FinancePage /></>, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await screen.findByText("周期已就绪");
    await act(async () => { await new Promise<void>((resolve) => window.setTimeout(resolve, 0)); });
    expect(cashflowsApi.list).not.toHaveBeenCalled();

    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    expect(cashflowsApi.list).toHaveBeenCalled();
  });

  it("离开明细时未完成的旧请求不能覆盖重新进入后的流水", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof cashflowsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(
      cashflowPage([{ ...cashflows[1], flow_no: "FLOW-LATEST" }]),
    );
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    try {
      await ui.click(screen.getByRole("tab", { name: "资金明细" }));
      await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledTimes(1));
      await ui.click(screen.getByRole("tab", { name: "总览" }));
      await ui.click(screen.getByRole("tab", { name: "资金明细" }));
      expect(await screen.findByText("FLOW-LATEST")).toBeInTheDocument();
    } finally {
      await act(async () => { finishOld(cashflowPage(cashflows)); await oldRequest; });
    }
    expect(screen.getByText("FLOW-LATEST")).toBeInTheDocument();
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
  });

  it("再次进入明细时保留筛选并刷新流水", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([cashflows[1]]));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("SR00001");
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" })));
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[1], flow_no: "SR-LATEST" }]));

    await ui.click(screen.getByRole("tab", { name: "总览" }));
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(await screen.findByText("SR-LATEST")).toBeInTheDocument();
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" }));
  });

  it("写入期间打开明细，完成后仍刷新当前流水", async () => {
    const period = {
      period: null, startDay: 16, ready: true, error: null,
      retry: () => undefined, setPeriod: () => undefined, useCurrentPeriod: () => undefined,
      usePreviousPeriod: () => undefined, useAllPeriods: () => undefined,
    };
    const { result, rerender } = renderHook(
      ({ visible }) => useFinanceResources(true, period, visible ? "cashflows" : "overview"),
      { initialProps: { visible: false } },
    );
    const refreshAfterWrite = result.current.load;
    rerender({ visible: true });
    await waitFor(() => expect(result.current.cashflowsReady).toBe(true));
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[1], flow_no: "AFTER-WRITE" }]));

    await act(async () => { await refreshAfterWrite(); });
    expect(result.current.cashflows[0]?.flow_no).toBe("AFTER-WRITE");
  });

  it("资金明细显示每笔流水的资金账户", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = (await screen.findByText("ZC00001")).closest("tr") as HTMLElement;
    expect(screen.getByRole("columnheader", { name: "资金账户" })).toBeInTheDocument();
    expect(within(row).getByText("经营主池")).toBeInTheDocument();
  });
  it("从审计按流水号跨期查账，随后可按原业务周期筛选", async () => {
    const view = renderLight(<FinancePage initialFundsTab="cashflows" />, { user: "admin" });
    await screen.findByText("ZC00001");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" })));
    view.rerender(<FinancePage active={false} />);
    vi.mocked(cashflowsApi.list).mockClear();
    view.rerender(<FinancePage initialFundsTab="cashflows" initialCashflowKeyword="ZC00001" />);
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      keyword: "ZC00001", direction: undefined, occurred_from: undefined, occurred_to: undefined, offset: 0,
    })));
    expect(cashflowsApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    expect(await screen.findByPlaceholderText("开始日期")).toHaveValue(previousReportPeriod().from);
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      keyword: "ZC00001", occurred_from: previousReportPeriod().from,
    })));
  });

  it("资金明细按页读取全部流水，筛选变化后回到第一页", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => {
      const row = params?.offset === 10 ? { ...cashflows[1], flow_no: "FLOW-PAGE-2" } : cashflows[0];
      return cashflowPage([row], { total: 2001, total_in: "5000.00", total_out: "100.00" });
    });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    await ui.click(screen.getByTitle("2"));
    expect(await screen.findByText("FLOW-PAGE-2")).toBeInTheDocument();
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }));
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("5,000.00");
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN", offset: 0 })));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
  });
  it("资金明细不提供新增流水入口", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    expect(screen.queryByRole("button", { name: "新增流水" })).toBeNull();
  });
  it("资金流水日期筛选使用日期范围控件（与工作室经营一致）", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));

    const rangeInputs = screen.getAllByLabelText("流水日期区间");
    expect(rangeInputs).toHaveLength(2);
    const rangePicker = rangeInputs[0]!.closest(".ant-picker");
    expect(rangePicker).toBeInTheDocument();
    expect(rangePicker!.querySelectorAll(".ant-picker-input")).toHaveLength(2);
  });

  it("展示订单号、收支明细及总收入/总支出", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(screen.getByText("ZC00001")).toBeInTheDocument();
    expect(screen.getAllByText("HS0001").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("总收入")).toBeInTheDocument();
    expect(screen.getByText("总支出")).toBeInTheDocument();
    expect(screen.getByText("回收成本")).toBeInTheDocument();
    expect(screen.getByText("回收收入")).toBeInTheDocument();
    expect(screen.getAllByText("800.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("500.00").length).toBeGreaterThanOrEqual(1);
  });

  it("总收入/总支出取服务端合计，不再对当页明细求和", async () => {
    // 明细只回当页（limit 上限 2000），合计必须来自服务端聚合：
    // 故意让合计与两条明细之和（IN 800 / OUT 500）不同，证明卡片没在本地累加。
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage(cashflows, {
      total: 5000,
      total_in: "123456.78",
      total_out: "87654.32",
      count_in: 3200,
      count_out: 1800,
    }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));

    await waitFor(() => expect(screen.getByText("总收入").parentElement).toHaveTextContent("123,456.78"));
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("87,654.32");
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("3200 笔");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("1800 笔");
    expect(screen.getByText("当前结果").parentElement).toHaveTextContent("5000");
  });

  it("流水支持按订单号、流水号或备注关键词筛选", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => cashflowPage(
      params?.keyword
        ? cashflows.filter((row) => `${row.order_no ?? ""} ${row.flow_no} ${row.category}`.includes(params.keyword!))
        : cashflows,
      { total: params?.keyword ? 1 : cashflows.length, total_in: "800.00", total_out: "1000.00" },
    ));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const search = screen.getByLabelText("流水搜索");
    await ui.type(search, "SELL");
    await waitFor(() => expect(vi.mocked(cashflowsApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "SELL" })));
    expect(screen.getByText("SR00001")).toBeInTheDocument();
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
    vi.mocked(cashflowsApi.list).mockClear();
    await ui.click(screen.getByRole("button", { name: "搜索流水" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledWith(expect.objectContaining({ keyword: "SELL" })));
  });

  it("资金中心卸载后不再下载上一会话的流水文件", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:old-flow");
    let finish!: (blob: Blob) => void;
    vi.mocked(cashflowsApi.exportCsv).mockReturnValueOnce(new Promise<Blob>((resolve) => { finish = resolve; }));
    const { result, unmount } = renderHook(() => useCashflowResources(false, { period: null } as never));
    try {
      let task!: Promise<void>;
      act(() => { task = result.current.exportCashflows(); });
      expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(1);
      unmount();
      finish(new Blob(["流水"]));
      await task;
      expect(url).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
      url.mockRestore();
    }
  });

  it("资金流水导出同帧触发只发送一次请求", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(cashflowsApi.exportCsv).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const { result } = renderHook(() => useCashflowResources(false, { period: null } as never));
    let first!: Promise<void>;
    act(() => { first = result.current.exportCashflows(); void result.current.exportCashflows(); });
    expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("导出失败")); await first; });
    vi.mocked(cashflowsApi.exportCsv).mockRejectedValueOnce(new Error("再次失败"));
    await act(async () => { await result.current.exportCashflows(); });
    expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(2);
  });

  it("资金流水导出使用当前日期和搜索条件", async () => {
    // 修复 #2：旧实现 exportCsv 漏传 keyword，筛关键词后导出的是全量。
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:flow");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.mocked(cashflowsApi.exportCsv).mockResolvedValue(new Blob(["csv"]));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    const previous = previousReportPeriod();
    await ui.type(screen.getByLabelText("流水搜索"), "SELL");
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "导出" })).toHaveClass("ui-export-button");
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(cashflowsApi.exportCsv)).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: "SELL", occurred_from: previous.from, occurred_to: previous.to, sort_desc: false }),
    ));
  });

  it("流水分页时关键词筛选的合计取服务端全量汇总", async () => {
    // 当前页只有部分流水，关键词筛选后仍应使用服务端汇总而不是当页求和。
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => cashflowPage(
      params?.keyword ? [cashflows[1]] : cashflows,
      { total: 5000, total_in: "123456.78", total_out: "87654.32" },
    ));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.type(screen.getByLabelText("流水搜索"), "SELL");
    await waitFor(() => expect(vi.mocked(cashflowsApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "SELL" })));
    // 本地已收窄到只剩 SELL 一条，但合计不得跟着塌成这一条的 800.00。
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
    expect((await screen.findByText("总收入")).parentElement).toHaveTextContent("123,456.78");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("87,654.32");
  });

  it("流水合计完全由服务端汇总，不按本地收窄重算", async () => {
    // 1.005 + 0.005 的展示口径由服务端 Decimal 汇总决定；前端不再按当前已加载行二次运算。
    const rows = [
      { ...cashflows[1], id: 21, amount: "1.005", order_no: "SE-A", direction: "IN", accounting_attribute: "SELF_REVENUE" },
      { ...cashflows[1], id: 22, amount: "0.005", order_no: "SE-B", direction: "IN", accounting_attribute: "SELF_REVENUE" },
      { ...cashflows[0], id: 23, amount: "9.00", order_no: "BUY-C", direction: "OUT", accounting_attribute: "SELF_DIRECT_COST" },
    ];
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage(rows, { total_in: "1.01", total_out: "9.00" }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    // 关键词 "SE" 本地收窄出两条 IN（SE-A / SE-B），排除 BUY-C；
    // 即便当前页面已加载全部 3 条，合计仍使用服务端返回的 1.01。
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => cashflowPage(
      params?.keyword ? rows.filter((row) => `${row.order_no} ${row.flow_no}`.includes(params.keyword!)) : rows,
      { total: rows.length, total_in: "1.01", total_out: "9.00" },
    ));
    await ui.type(screen.getByLabelText("流水搜索"), "SE");
    await waitFor(() => expect(vi.mocked(cashflowsApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "SE" })));
    expect(screen.queryByText("BUY-C")).not.toBeInTheDocument();
    expect((await screen.findByText("总收入")).parentElement).toHaveTextContent("1.01");
  });
});

describe("FinancePage：资金明细展示与筛选", () => {
  it("资金明细按账簿列区分业务资金与工作室运营", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([
      cashflows[0],
      { ...cashflows[1], id: 3, category: "房租", direction: "OUT", amount: "200.00", ledger_type: "STUDIO", source_type: "MANUAL", source_id: null, source: "MANUAL" },
    ], { total_in: "800.00", total_out: "700.00" }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(screen.getByText("业务资金")).toBeInTheDocument();
    expect(screen.getAllByText("工作室运营").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("combobox", { name: "流水状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "流水资金性质" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "资金性质" })).not.toBeInTheDocument();
  });

  it("资金流水加载期间统计显示占位，失败后显示不可用", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const income = screen.getByText("总收入").parentElement as HTMLElement;
    expect(income).toHaveTextContent("-");
    expect(income).not.toHaveTextContent("不可用");
    await act(async () => fail(new Error("流水加载失败")));
    await waitFor(() => expect(income).toHaveTextContent("不可用"));
  });

  it("FE-229：资金流水失败时统计不可用且筛选禁用", async () => {
    vi.mocked(cashflowsApi.list).mockRejectedValueOnce(new Error("cashflows down"));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));

    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("资金流水数据不可用，请点击“重新加载”。")).not.toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("不可用");
    expect(screen.getByRole("combobox", { name: "流水方向" })).toBeDisabled();
  });

  it.each(["total_in", "total_out"] as const)("资金流水缺少 %s 时显示不可用并可重试", async (missing) => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce({
      ...cashflowPage(cashflows, { total_in: "800.00", total_out: "500.00" }),
      [missing]: undefined,
    } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));

    expect(await screen.findByText(/资金流水汇总数据不完整/)).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("不可用");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("不可用");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("800.00");
  });

  it.each([{ total: -1 }, { items: undefined }])("资金流水分页数据无效时显示错误并可重试", async (invalid) => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce({ ...cashflowPage(cashflows), ...invalid } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(await screen.findByText(/资金流水数据不完整/)).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("不可用");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
  });

  it("切换流水日期请求失败时展示原因并按当前日期重试", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    vi.mocked(cashflowsApi.list).mockRejectedValueOnce(new Error("流水连接超时"));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    expect(await screen.findByText(/流水连接超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    const previous = previousReportPeriod();
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previous.from, occurred_to: previous.to })));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    expect(screen.queryByText(/流水连接超时/)).toBeNull();
  });

  it("旧日期请求失败不会覆盖新日期的流水结果", async () => {
    let rejectOld!: (reason: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((_resolve, reject) => { rejectOld = reject; });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(oldRequest);
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from })));
    await ui.click(screen.getByRole("button", { name: "本期" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    await act(async () => { rejectOld(new Error("旧请求失败")); await oldRequest.catch(() => undefined); });
    expect(screen.queryByText(/旧请求失败/)).toBeNull();
    expect(screen.getByText("ZC00001")).toBeInTheDocument();
  });

  it("修改收支筛选后列表和汇总自动同步", async () => {
    let finish!: (value: Awaited<ReturnType<typeof cashflowsApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => params?.direction === "IN"
      ? pending
      : cashflowPage(cashflows, { total_in: "800.00", total_out: "500.00" }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    expect(screen.queryByRole("button", { name: "查询" })).toBeNull();
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" })));
    expect(screen.getByRole("button", { name: "导出" })).toBeDisabled();
    await act(async () => { finish(cashflowPage([cashflows[1]], { total_in: "800.00", total_out: "0.00", count_in: 1, count_out: 0 })); await pending; });
    expect(await screen.findByText("SR00001")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
    expect(screen.queryByText("ZC00001")).toBeNull();
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("0.00");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("0 笔");
  });

  it("资金明细不显示操作列", async () => {
    const original = { ...cashflows[0], flow_no: "MANUAL-REV", source_type: "MANUAL", source: "MANUAL", order_id: null, is_reversed: false };
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([original]));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = (await screen.findByText("MANUAL-REV")).closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "冲销" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "操作" })).toBeNull();
  });

});
