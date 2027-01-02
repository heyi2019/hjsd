import { emptyMonthlyAmounts } from "@fixtures/shared/api/api-responses";
import { AnalysisReport } from "@/operations/reports/AnalysisReport";
import { ReportExportButton } from "@/operations/reports/ReportExportButton";
import { DailyPnl } from "@/operations/reports/daily/DailyPnlReport";
import { DailyCenter } from "@/operations/reports/daily/DailyCenter";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import dayjs from "dayjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { ReportsPage } from "@/operations/ReportsPage";
import { DataCenterPanel } from "@/operations/reports/DataCenterPanel";
import { Commission } from "@/operations/reports/commission/CommissionReport";
import { MonthlyPnl } from "@/operations/reports/profit/MonthlyPnlReport";
import { BusinessPnl } from "@/operations/reports/profit/BusinessPnlReport";
import { OrderProfit } from "@/operations/reports/profit/OrderProfitReport";
import { currentReportPeriod, previousReportPeriod } from "@/shared/lib/reportPeriod";
import { resolveMock, resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { antdRangeValues, setAntdDateRange } from "@fixtures/shared/ui/antdRange";
import { appMessage } from "@/shared/ui/appFeedback";
import { commissionResponse, dataCenterSummary, orderLedgerSummary, poolBalancesResponse, reportResponse } from "@fixtures/shared/api/api-responses";

import { ordersApi } from "@/shared/api/orders-api/orders";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
import { employeesApi, teamsApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { reportsApi } from "@/shared/api/reports.api";
import * as downloads from "@/shared/api/download";
import { optionSetsApi } from "@/shared/api/options.api";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";
import { ReportsActiveContext, useReport } from "@/operations/reports/shared";
import * as client from "@/shared/api/client";
import { useSession } from "@/shared/state/session";
import * as sessionState from "@/shared/state/session";

it("业务周期必须由共享上下文提供", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const preventExpectedError = (event: ErrorEvent) => {
    if (event.error?.message?.includes("BusinessPeriodProvider")) event.preventDefault();
  };
  window.addEventListener("error", preventExpectedError);
  try {
    expect(() => renderHook(() => useBusinessPeriod())).toThrow("BusinessPeriodProvider");
  } finally {
    window.removeEventListener("error", preventExpectedError);
    errors.mockRestore();
  }
});
it("报表旧刷新回调使用当前筛选且停用或卸载后不请求", async () => {
  const fetchReport = vi.fn(async (filter: string) => filter);
  let reload!: () => void;
  function Probe({ filter }: { filter: string }) {
    const report = useReport(() => fetchReport(filter), [filter]);
    reload = report.reload;
    return <span>{report.data}</span>;
  }
  const view = renderLight(<ReportsActiveContext.Provider value><Probe filter="旧" /></ReportsActiveContext.Provider>);
  await screen.findByText("旧");
  const oldReload = reload;
  view.rerender(<ReportsActiveContext.Provider value><Probe filter="新" /></ReportsActiveContext.Provider>);
  await screen.findByText("新");
  act(oldReload);
  await waitFor(() => expect(fetchReport).toHaveBeenLastCalledWith("新"));
  view.rerender(<ReportsActiveContext.Provider value={false}><Probe filter="新" /></ReportsActiveContext.Provider>);
  const before = fetchReport.mock.calls.length;
  act(oldReload);
  expect(fetchReport).toHaveBeenCalledTimes(before);
  view.unmount();
  act(oldReload);
  expect(fetchReport).toHaveBeenCalledTimes(before);
});
let ui: ReturnType<typeof userEvent.setup>;
const firstReportPage = { limit: 10, offset: 0, sort_desc: true };

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

// jsdom 不执行真实下载跳转；屏蔽 anchor.click，避免导出测试留下 navigation 定时器拖住全量单测。
// 同时 jsdom 未实现 URL.createObjectURL/revokeObjectURL，导出成功分支依赖它，置为安全桩。
// 必须在「每个用例」的 beforeEach 内（clearAllMocks 之后）重新挂桩：setup.ts 的 afterEach 会
// resetAllMocks，清空 beforeAll 桩的 mockReturnValue；若是文件内后续用例（如「导出成功后」）
// 会读到真实 jsdom Blob 而抛 "cannot read the bytes of a jsdom Blob"，误入错误分支。
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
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
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");
vi.mock("@/business/shared/order_detail/OrderDetail", () => ({
  OrderDetail: ({ onCashflowChanged }: { onCashflowChanged: () => void }) => <button onClick={onCashflowChanged}>完成资金明细修改</button>,
}));

vi.mock("@/shared/ui", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { LightweightDataTable } = await import("@fixtures/shared/ui/LightweightDataTable");
  const DataTable = (props: Parameters<typeof LightweightDataTable>[0] & { emptyText?: ReactNode; loadFailed?: boolean }) => <>
    <LightweightDataTable {...props} />
    {!props.loadFailed && !props.loading && props.rows.length === 0 && <div>{props.emptyText ?? "暂无数据"}</div>}
  </>;
  return { ...actual, DataTable };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(reportsApi.analysis).mockResolvedValue([]);
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  // 每个用例重新挂桩，覆盖上一份用例 afterEach(resetAllMocks) 对桩实现的清空。
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  resolveMock(vi.mocked(reportsApi.monthlyPnl), reportResponse([], emptyMonthlyAmounts));
  resolveMock(vi.mocked(reportsApi.commission), commissionResponse([], { order_count: 0, profit_base: "0" }));
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 7, username: "operator", display_name: "业务同事", is_active: true },
    { id: 8, username: "finance", display_name: "财务同事", is_active: true },
  ]);
  vi.mocked(teamsApi.list).mockResolvedValue([{ id: 2, code: "team_2", name: "测试团队", is_active: true }]);
  resolveMock(vi.mocked(reportsApi.businessPnl), reportResponse([], {}));
  resolveMock(vi.mocked(reportsApi.dataCenter), dataCenterSummary());
  resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([], { income: "0", cost: "0", rebate: "0", net_profit: "0" }));
  resolveMock(vi.mocked(reportsApi.exportCsv), new Blob(["csv"]));
  vi.mocked(ordersApi.ledgerSummary).mockResolvedValue(orderLedgerSummary({ total_count: 2, status_counts: { ACTIVE: 1 } }));
  // 数据中心面板（同页挂载）：空池空单——本文件只关心报表 Tab，桩位兜底即可。
  vi.mocked(poolsApi.list).mockResolvedValue([]);
  // 空池 → 批量余额返回空 items 与零汇总（服务端聚合）。
  resolveMock(vi.mocked(poolsApi.balances), poolBalancesResponse([], { available: "0.00", deposit_held: "0.00" }));
});

async function gotoTab(label: string) {
  const parent = label === "订单利润" ? "业务分析" : label === "分润对账" ? "人员业绩" : "经营总览";
  if (!screen.queryByRole("tab", { name: label })) await ui.click(screen.getByRole("tab", { name: parent }));
  await ui.click(await screen.findByRole("tab", { name: label }, { timeout: 10_000 }));
}

describe("ReportsPage：经营中心报表", () => {
  it("人员薪资按经营期间查已发工资，按员工联动分次发放明细和实发合计", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 28, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const first = { employee_id: 7, employee_name: "方舟", period_start: "2026-11-16", period_end: "2026-12-15" };
    const second = { ...first, employee_id: 8, employee_name: "林云" };
    const others = { gross: "600.00", deduction: "0.00", net: "600.00" };
    renderLight(<ReportsPage initialReportFrom="2026-11-16" initialReportTo="2026-12-15" />, { user: "admin" });
    const tab = await screen.findByRole("tab", { name: "人员薪资" });
    vi.mocked(reportsApi.payrollExpenses).mockResolvedValueOnce({
      items: [
        { ...first, id: 31, paid_on: "2026-12-16", recognized_on: "2026-12-15", gross: "700.00", deduction: "70.00", net: "630.00" },
        { ...second, id: 30, paid_on: "2026-12-09", recognized_on: "2026-12-09", ...others },
        { ...first, id: 29, paid_on: "2026-11-30", recognized_on: "2026-11-30", gross: "500.00", deduction: "50.00", net: "450.00" },
      ],
      people: [{ ...first, gross: "1200.00", deduction: "120.00", net: "1080.00" }, { ...second, ...others }],
      total: { gross: "1800.00", deduction: "120.00", net: "1680.00" },
    }).mockResolvedValueOnce({
      items: [{ ...second, ...others, id: 32, paid_on: "2026-12-20", recognized_on: "2026-12-20",
        period_start: "2026-12-16", period_end: "2027-01-15" }],
      people: [{ ...second, ...others }], total: others,
    }).mockResolvedValue({ items: [], people: [], total: { gross: "0.00", deduction: "0.00", net: "0.00" } });
    await ui.click(tab);
    expect(await screen.findByText("1,680.00")).toBeVisible();
    expect(reportsApi.payrollExpenses).toHaveBeenLastCalledWith({ from: "2026-11-16", to: "2026-12-15" });
    const row = screen.getByRole("row", { name: /方舟.*2026-12-16/ });
    expect(row).toHaveTextContent("2026-11-16 至 2026-12-15");
    expect(within(row).getByRole("cell", { name: "2026-12-15" })).toBeVisible();
    expect(within(row).getByText("630.00")).toBeVisible();
    const daily = () => screen.getByRole("img", { name: "实发工资日趋势" }).querySelector("desc");
    expect(daily()).toHaveTextContent("2026-12-09：600.00 元");
    expect(daily()).toHaveTextContent("2026-12-15：0.00 元；2026-12-16：630.00 元");
    expect(screen.queryByRole("button", { name: /发放工资|确认结算/ })).toBeNull();
    await ui.click(screen.getByRole("combobox", { name: "薪资人员筛选" }));
    await ui.click(await screen.findByText("方舟", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText("1,080.00")).toBeVisible();
    expect(daily()).toHaveTextContent("2026-12-09：0.00 元");
    expect(daily()).toHaveTextContent("2026-12-16：630.00 元");
    expect(screen.getAllByRole("row", { name: /方舟/ })).toHaveLength(2);
    expect(screen.queryByRole("row", { name: /林云/ })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "本期" }));
    expect(await screen.findByText("该员工在所选区间无工资发放记录")).toBeVisible();
    expect(screen.queryByRole("region", { name: "工资发放曲线" })).toBeNull();
    expect(screen.queryByText("1,080.00")).toBeNull();
    expect(screen.queryByText("600.00")).toBeNull();
    await ui.click(screen.getByRole("button", { name: "清空人员筛选" }));
    expect(await screen.findByRole("row", { name: /林云/ })).toBeVisible();
    expect(daily()).toHaveTextContent("2026-12-20：600.00 元");
    expect(daily()).not.toHaveTextContent("2026-12-29");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    expect(await screen.findByText("所选区间无工资发放记录")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "查看全部时间" }));
    await waitFor(() => expect(reportsApi.payrollExpenses).toHaveBeenLastCalledWith({}));
  });

  it("工资发放曲线按实际发放日合并实发工资，跨月可切换自然月且不重复请求", async () => {
    const person = { employee_id: 7, employee_name: "方舟", period_start: "2026-11-16", period_end: "2026-12-15" };
    const total = { gross: "1450.30", deduction: "59.00", net: "1391.30" };
    vi.mocked(reportsApi.payrollExpenses).mockResolvedValue({
      items: [
        { ...person, id: 4, paid_on: "2027-01-02", recognized_on: "2026-12-15", gross: "250.00", deduction: "50.00", net: "200.00" },
        { ...person, id: 3, paid_on: "2026-12-02", recognized_on: "2026-12-02", gross: "0.00", deduction: "-1.00", net: "1.00" },
        { ...person, id: 2, paid_on: "2026-12-01", recognized_on: "2026-12-01", gross: "200.10", deduction: "0.00", net: "200.10" },
        { ...person, id: 1, paid_on: "2026-12-01", recognized_on: "2026-12-01", gross: "1000.20", deduction: "10.00", net: "990.20" },
      ], people: [{ ...person, ...total }], total,
    });
    renderLight(<ReportsPage initialReportFrom="2026-11-16" initialReportTo="2026-12-15" />, { user: "admin" });
    await gotoTab("人员薪资");
    const chart = within(await screen.findByRole("region", { name: "工资发放曲线" }));
    const daily = chart.getByRole("img", { name: "实发工资日趋势" });
    expect(daily.querySelector("desc")).toHaveTextContent("2026-12-01：1,190.30 元；2026-12-02：1.00 元");
    fireEvent.keyDown(daily, { key: "End" });
    expect(daily).toHaveTextContent("2027-01-02：200.00 元");
    await ui.click(chart.getByText("按月"));
    expect(chart.getByRole("img", { name: "实发工资月趋势" }).querySelector("desc"))
      .toHaveTextContent("2026-12：1,191.30 元；2027-01：200.00 元");
    await ui.click(chart.getByText("按日"));
    expect(chart.getByRole("img", { name: "实发工资日趋势" })).toBeVisible();
    expect(reportsApi.payrollExpenses).toHaveBeenCalledTimes(1);
  });

  it("人员薪资保留未关联工资单的历史流水，单独退回扣款显示负扣款", async () => {
    const total = { gross: "0.00", deduction: "-3.05", net: "3.05" };
    const person = { ...total, employee_id: null, employee_name: "未关联工资单" };
    vi.mocked(reportsApi.payrollExpenses).mockResolvedValue({
      items: [{ ...person, id: -97, period_start: null, period_end: null, paid_on: "2026-12-01", recognized_on: "2026-12-01" }],
      people: [person], total,
    });
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("人员薪资");
    const row = await screen.findByRole("row", { name: /未关联工资单/ });
    expect(within(row).getByText("-3.05")).toBeVisible();
    expect(within(row).getByText("3.05")).toBeVisible();
    expect(within(row).getByText("—")).toBeVisible();
  });

  it("工资发放曲线遇到无效发放日期可重试，全部时间按月保留零实发记录", async () => {
    const total = { gross: "300.00", deduction: "300.00", net: "0.00" };
    const person = { ...total, employee_id: 7, employee_name: "方舟" };
    const response = (paid_on: string) => ({
      items: [{ ...person, id: 24, period_start: "2026-02-16", period_end: "2026-03-15", paid_on, recognized_on: "2026-02-28" }],
      people: [person], total,
    });
    vi.mocked(reportsApi.payrollExpenses).mockResolvedValueOnce(response("2026-02-30")).mockResolvedValue(response("2026-02-28"));
    renderLight(<ReportsPage initialReportAll />, { user: "admin" });
    await gotoTab("人员薪资");
    expect(await screen.findByText("报表数据不完整，请重新加载")).toBeVisible();
    expect(screen.queryByRole("region", { name: "工资发放曲线" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    const chart = await screen.findByRole("img", { name: "实发工资月趋势" });
    expect(chart.querySelector("desc")).toHaveTextContent("2026-02：0.00 元");
  });

  it("人员薪资仅对同时有经营损益、资金和全员工资查看权限的人开放", async () => {
    const original = sessionState.useSession;
    for (const missing of ["payroll.read.all", "payroll.read", "report.pnl.read", "finance.read"]) {
      const access = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
        ...original(), can: code => code !== missing,
      }));
      try {
        const view = renderLight(<ReportsPage />, { user: "admin" });
        await screen.findByRole("tab", { name: "人员业绩" });
        expect(screen.queryByRole("tab", { name: "人员薪资" })).toBeNull();
        view.unmount();
      } finally {
        access.mockRestore();
      }
    }
    expect(reportsApi.payrollExpenses).not.toHaveBeenCalled();
  });

  it("投资与收益只展示看板，具备办理权限也不显示注资和提取入口", async () => {
    const total = { investment: "500.00", operating_profit: "200.00", withdrawal: "100.00", net_profit: "150.00" };
    vi.mocked(reportsApi.investment).mockResolvedValue({ total, items: [] });
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("投资与收益");
    expect(await screen.findByText("月度投资与收益")).toBeInTheDocument();
    await waitFor(() => expect(reportsApi.investment).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /注资|提取利润/ })).toBeNull();
  });

  it("只有报表权限时只展示独立分润对账，不加载金额报表", async () => {
    const original = sessionState.useSession;
    const access = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
      ...original(), can: code => code === "report.read",
    }));
    try {
      const view = renderLight(<ReportsPage />, { user: "admin" });
      expect(await screen.findByRole("tab", { name: "分润对账" })).toBeInTheDocument();
      expect(screen.queryByRole("tab", { name: "业务分析" })).not.toBeInTheDocument();
      expect(reportsApi.businessPnl).not.toHaveBeenCalled();
      expect(reportsApi.analysis).not.toHaveBeenCalled();
      expect(screen.queryByRole("tab", { name: "经营总览" })).not.toBeInTheDocument();
      expect(reportsApi.orderProfit).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      access.mockRestore();
    }
  });
  it("订单利润的空筛选结果可查看全部时间并重新加载", async () => {
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("订单利润");
    await screen.findByText("所选区间无订单");
    await ui.click(screen.getByRole("button", { name: "查看全部时间" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenLastCalledWith(firstReportPage));
    expect(screen.queryByRole("button", { name: "查看全部时间" })).not.toBeInTheDocument();
  });
  it("分润对账的空筛选结果可清除人员而保留日期", async () => {
    renderLight(<ReportsPage initialReportTab="commission" />, { user: "admin" });
    await screen.findByText("所选区间无分润记录");
    await ui.click(screen.getByRole("combobox", { name: "分润人员筛选" }));
    await ui.click(await screen.findByText("业务同事", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith(expect.objectContaining({ user_id: 7, ...currentReportPeriod() })));
    await ui.click(screen.getByRole("button", { name: "清空人员筛选" }));
    expect(screen.getByRole("combobox", { name: "分润人员筛选" })).toHaveFocus();
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ ...firstReportPage, all_people: true, ...currentReportPeriod() }));
    expect(screen.queryByRole("button", { name: "清空人员筛选" })).not.toBeInTheDocument();
  });
  it("订单利润保留未知业务类型编码", async () => {
    resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([{
      order_id: 42, order_no: "XX0042", order_type: "FUTURE_TYPE", sale_date: "2026-11-01",
      status: "COMPLETED", income: "100", cost: "50", rebate: "0", net_profit: "50", personnel_cost: "12", order_net_profit: "38",
    }], { income: "100", cost: "50", rebate: "0", net_profit: "50" }));
    renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("FUTURE_TYPE")).toBeInTheDocument();
    expect(screen.getByText("每单净利润")).toBeInTheDocument();
  });

  it("业务级损益保留未知业务模式与类型编码", async () => {
    resolveMock(vi.mocked(reportsApi.businessPnl), reportResponse([
      { order_type: "HS", business_mode: "FUTURE_MODE", business_type: "FUTURE_BUSINESS", main_income: "100", cost: "50", main_profit: "50" },
    ], { main_income: "100", cost: "50", main_profit: "50" }));
    renderLight(<BusinessPnl range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("FUTURE_MODE")).toBeInTheDocument();
    expect(screen.getByText("FUTURE_BUSINESS（HS）")).toBeInTheDocument();
  });
  it("分润对账打开订单先展示出库日期，缺少出库日期时展示入库日期", async () => {
    const rows = [
      { order_id: 42, order_no: "HS0042", inventory_date: "2026-10-01", outbound_date: "2026-11-01", profit_base: "50", orders: [] },
      { order_id: 43, order_no: "HS0043", inventory_date: "2026-10-02", outbound_date: null, profit_base: "10", orders: [] },
    ];
    resolveMock(vi.mocked(reportsApi.commission), commissionResponse(rows, { order_count: 2, profit_base: "60" }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(() => new Promise<never>(() => {}));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    for (const [name, date] of [["HS0042", "出库日期2026-11-01"], ["HS0043", "入库日期2026-10-02"]]) {
      await ui.click(await screen.findByRole("button", { name }));
      const preview = await screen.findByRole("group", { name: "订单摘要" });
      expect(preview).toHaveAttribute("aria-busy", "true");
      expect(preview).toHaveTextContent(name);
      expect(preview).toHaveTextContent(date);
      expect(preview).not.toHaveTextContent("核算日期");
      await ui.click(within(screen.getByRole("dialog", { name: "订单详情" })).getByRole("button", { name: "Close" }));
    }
  });
  it.each(["订单利润", "分润对账"])("%s 中修改资金明细后刷新报表", async (report) => {
    const profitRows = [{ order_id: 42, order_no: "HS0042", order_type: "HS", sale_date: "2026-11-01", status: "COMPLETED", income: "100", cost: "50", rebate: "0", net_profit: "50", personnel_cost: "0", order_net_profit: "50" }];
    const commissionRows = [{ order_id: 42, order_no: "HS0042", inventory_date: "2026-10-01", outbound_date: "2026-11-01", profit_base: "50", orders: [] }];
    if (report === "订单利润") {
      vi.mocked(reportsApi.orderProfit).mockResolvedValueOnce(reportResponse(profitRows, { income: "100", cost: "50", rebate: "0", net_profit: "50" }) as never)
        .mockResolvedValue(reportResponse(profitRows, { income: "100", cost: "20", rebate: "0", net_profit: "80" }) as never);
    } else {
      vi.mocked(reportsApi.commission).mockResolvedValueOnce(commissionResponse(commissionRows, { order_count: 1, profit_base: "50" }) as never)
        .mockResolvedValue(commissionResponse(commissionRows, { order_count: 1, profit_base: "80" }) as never);
    }
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1 }, orders: [] } as never);
    renderLight(report === "订单利润" ? <OrderProfit range={{ params: {}, picker: null }} /> : <Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "HS0042" }));
    expect(await screen.findByRole("dialog", { name: "订单详情" })).toBeInTheDocument();
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(42, { fresh: true, imagePreviews: true });
    await ui.click(await screen.findByRole("button", { name: "完成资金明细修改" }));
    expect(await screen.findByText("80.00")).toBeInTheDocument();
  });
  it.each(["business", "game", "channel"] as const)("%s 查单修改后按原期间刷新汇总", async (dimension) => {
    const params = { from: "2026-11-01", to: "2026-11-30" };
    const range = { params, picker: null };
    const business = (amount: string) => reportResponse([{ order_type: "HS", order_count: 1, main_profit: amount }], { main_profit: amount });
    const analysis = (amount: string) => ({ items: [{ key: "sample", name: "样本", count: 1, profit: amount }], total: 1 });
    resolveMockOnce(vi.mocked(reportsApi.businessPnl), business("50"));
    resolveMock(vi.mocked(reportsApi.businessPnl), business("80"));
    resolveMockOnce(vi.mocked(reportsApi.analysis), analysis("50"));
    resolveMock(vi.mocked(reportsApi.analysis), analysis("80"));
    const amounts = { income: "100", cost: "50", rebate: "0", net_profit: "50" };
    resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([{ order_id: 42, order_no: "HS0042", ...amounts, personnel_cost: "0", order_net_profit: "50" }], amounts));
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1 }, orders: [] } as never);
    renderLight(dimension === "business" ? <BusinessPnl range={range} /> : <AnalysisReport dimension={dimension} range={range} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "50.00" }));
    await ui.click(await screen.findByRole("button", { name: "HS0042" }));
    const changed = await screen.findByRole("button", { name: "完成资金明细修改" });
    await ui.click(changed);
    const dialog = screen.queryByRole("dialog", { name: "订单详情" });
    if (dialog) fireEvent.click(dialog.querySelector(".ant-modal-close")!);
    await ui.click(await screen.findByRole("button", { name: /^返回/ }));
    expect(await screen.findByRole("button", { name: "80.00" })).toBeInTheDocument();
    if (dimension === "business") expect(reportsApi.businessPnl).toHaveBeenLastCalledWith(params);
    else expect(reportsApi.analysis).toHaveBeenLastCalledWith(dimension, expect.objectContaining(params));
  });

  it("订单号搜索和导出复用当前范围，清除只移除订单号", async () => {
    const period = { from: "2026-11-08", to: "2026-11-15" };
    const scope = { ...period, team_id: 3, order_type: "HS", game: "测试游戏", channel: "测试渠道" };
    renderLight(<OrderProfit range={{ params: period, picker: null }} teamId={3} orderType="HS" game={scope.game} channel={scope.channel} />, { user: "admin" });
    const input = screen.getByRole("searchbox", { name: "订单号搜索" });
    await ui.type(input, " hs00 {Enter}");
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ ...firstReportPage, ...scope, keyword: "hs00" }));
    await ui.click(screen.getByRole("button", { name: "导出" }));
    expect(reportsApi.exportCsv).toHaveBeenLastCalledWith("order-profit", { ...scope, keyword: "hs00", sort_desc: true });
    await ui.clear(input);
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ ...firstReportPage, ...scope }));
  });

  it.each([false, true])("订单利润切换日期保留已搜索的订单号和时序，列表和导出一致，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    const period = { from: "2026-11-01", to: "2026-11-30" };
    const view = renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    if (mobile) await ui.click(screen.getByRole("button", { name: "筛选" }));
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await ui.type(screen.getByRole("searchbox", { name: "订单号搜索" }), "HS0042{Enter}");
    expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ ...firstReportPage, keyword: "HS0042", sort_desc: false });
    vi.mocked(reportsApi.orderProfit).mockClear();
    await act(async () => { view.rerender(<OrderProfit range={{ params: period, picker: null }} />); });
    const filters = { ...period, keyword: "HS0042", sort_desc: false };
    expect(reportsApi.orderProfit).toHaveBeenCalledTimes(1);
    expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ ...firstReportPage, ...filters });
    await ui.click(screen.getByRole("button", { name: "导出" }));
    expect(reportsApi.exportCsv).toHaveBeenLastCalledWith("order-profit", filters);
  });

  it("导出文件名包含团队名和人员名并保留实际筛选编号", async () => {
    const download = vi.spyOn(downloads, "downloadBlob").mockImplementation(() => undefined);
    renderLight(<ReportExportButton name="commission" params={{ team_id: 3, user_id: 5 }} teamName="华东/组" personName="小轩" />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(download).toHaveBeenCalledWith(expect.any(Blob), "分润对账-华东_组-小轩-全部时间.csv"));
    expect(reportsApi.exportCsv).toHaveBeenCalledWith("commission", expect.objectContaining({ team_id: 3, user_id: 5 }));
  });

  it("核算支出原单修改后月报与已打开的明细同步更新", async () => {
    const month = (amount: string) => reportResponse([{ ...emptyMonthlyAmounts, month: "2026-11", recognized_expense: amount }], emptyMonthlyAmounts);
    const details = (amount: string) => ({
      items: [{ id: 42, number: "HS0042", day: "2026-11-01", amount }], total: amount, by_source: {},
    });
    resolveMockOnce(vi.mocked(reportsApi.monthlyPnl), month("100"));
    resolveMock(vi.mocked(reportsApi.monthlyPnl), month("120"));
    resolveMockOnce(vi.mocked(reportsApi.monthlyDetails), details("100"));
    resolveMock(vi.mocked(reportsApi.monthlyDetails), details("120"));
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1 }, orders: [] } as never);
    renderLight(<MonthlyPnl range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "100.00" }));
    await ui.click(await screen.findByRole("button", { name: "HS0042" }));
    await ui.click(await screen.findByRole("button", { name: "完成资金明细修改" }));
    const order = (await screen.findByRole("button", { name: "完成资金明细修改" })).closest("[role=dialog]")!;
    fireEvent.click(order.querySelector(".ant-modal-close")!);
    const detail = await screen.findByRole("dialog", { name: /核算支出/ });
    await waitFor(() => expect(detail.querySelector("p")).toHaveTextContent(/月报金额\s*120.00\s*明细合计\s*120.00/));
    expect(screen.getByRole("button", { name: "120.00" })).toBeInTheDocument();
  });
  it("点击分润对账订单号查看对应订单详情", async () => {
    resolveMock(vi.mocked(reportsApi.commission), commissionResponse([{
      order_id: 43, order_no: "HS0043", inventory_date: "2026-11-01", outbound_date: null,
      profit_base: null, allocation_unconfigured: true, orders: [],
    }], { order_count: 1, profit_base: "0" }));
    vi.mocked(ordersApi.executionDetail).mockReturnValue(new Promise(() => {}));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "HS0043（未配置）" }));
    expect(await screen.findByRole("dialog", { name: "订单详情" })).toBeInTheDocument();
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(43, { fresh: true, imagePreviews: true });
  });
  it("未关联库存的历史订单也能查看详情", async () => {
    resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([{
      order_id: 44, order_no: "HS0044", order_type: "HS", sale_date: "2026-11-01",
      status: "COMPLETED", income: "100", cost: "50", rebate: "0", net_profit: "50", personnel_cost: "0", order_net_profit: "50",
    }], { income: "100", cost: "50", rebate: "0", net_profit: "50" }));
    vi.mocked(ordersApi.executionDetail)
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 503 } })
      .mockRejectedValue({ isAxiosError: true, response: { status: 404, data: {
        code: "RESOURCE_NOT_FOUND", message: "订单未关联库存账号",
      } } });
    vi.mocked(ordersApi.get).mockResolvedValue({ id: 44, order_no: "HS0044", order_type: "HS", account_id: null, trade_date: "2026-11-01", events: [], cashflows: [], rebates: [] } as never);
    renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "HS0044" }));
    expect(await screen.findByText("服务暂时不可用，请稍后重试。")).toBeInTheDocument();
    expect(ordersApi.get).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("该订单未关联库存账号，以下为订单记录。")).toBeInTheDocument();
    expect(ordersApi.get).toHaveBeenCalledTimes(1);
  });
  it("关闭订单详情后旧请求失败不再查询订单", async () => {
    resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([{
      order_id: 45, order_no: "HS0045", order_type: "HS", sale_date: "2026-11-01",
      status: "COMPLETED", income: "100", cost: "50", rebate: "0", net_profit: "50", personnel_cost: "0", order_net_profit: "50",
    }], { income: "100", cost: "50", rebate: "0", net_profit: "50" }));
    let rejectDetail!: (reason: Error) => void;
    vi.mocked(ordersApi.executionDetail).mockReturnValue(new Promise((_resolve, reject) => { rejectDetail = reject; }));
    renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "HS0045" }));
    const preview = await screen.findByRole("group", { name: "订单摘要" });
    expect(preview).toHaveAttribute("aria-busy", "true");
    expect(preview).toHaveTextContent("HS0045");
    expect(preview).toHaveTextContent("核算日期2026-11-01");
    expect(preview).toHaveTextContent("正在更新订单详情");
    await ui.click(within(await screen.findByRole("dialog", { name: "订单详情" })).getByRole("button", { name: "Close" }));
    await act(async () => { rejectDetail(new Error("迟到失败")); });
    expect(ordersApi.get).not.toHaveBeenCalled();
  });
  it("公司比例未配置的订单不显示已确认分润", async () => {
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([{
      order_id: 10, order_no: "HS0001", inventory_date: "2026-09-01", outbound_date: "2026-09-04",
      profit_base: null, personnel_profit_base: null, allocation_unconfigured: true,
      orders: [{ user_id: 1, user_name: "张三", order_id: 10, order_no: "HS0001", profit_base: null, rate: "20.00", allocation_unconfigured: true }],
    }], { order_count: 1, profit_base: "0.00" }));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByRole("cell", { name: "未配置" })).toBeInTheDocument();
  });
  it("分润待调整订单不显示自动缩减后的金额", async () => {
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([{
      order_id: 10, order_no: "HS0001", inventory_date: "2026-10-02", outbound_date: "2026-10-04",
      profit_base: "159.75", personnel_profit_base: "159.75", needs_adjustment: true,
      orders: [{ user_id: 1, user_name: "张三", order_id: 10, order_no: "HS0001", profit_base: "159.75", rate: "55.00", needs_adjustment: true }],
    }], { order_count: 1, profit_base: "0.00" }));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByRole("cell", { name: "待调整" })).toBeInTheDocument();
    await ui.click(await screen.findByRole("button", { name: /展开.*HS0001/ }));
    const detail = within(document.querySelector(".commission-detail-table") as HTMLElement);
    expect(detail.getByText("待调整")).toBeInTheDocument();
    expect(detail.queryByText("55.00%")).not.toBeInTheDocument();
    expect(screen.queryAllByText(/159\.75/)).toHaveLength(0);
  });
  it.each([
    ["月度损益", MonthlyPnl],
    ["订单利润", OrderProfit],
    ["分润对账", Commission],
  ] as const)("手机%s切换时序不增加筛选条件数", async (_label, Component) => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<Component range={{ params: {}, picker: null }} />, { user: "admin" });
    const filters = screen.getByRole("button", { name: "筛选" });
    await ui.click(filters);
    const oldest = screen.getByRole("button", { name: "最旧在前" });
    await ui.click(oldest);
    expect(oldest).toHaveAttribute("aria-pressed", "true");
    await ui.click(filters);
    expect(filters).toHaveAccessibleName("筛选");
  });

  it.each([
    ["月度损益", MonthlyPnl, "monthly-pnl"],
    ["订单利润", OrderProfit, "order-profit"],
    ["分润对账", Commission, "commission"],
  ] as const)("%s 导出跟随当前时序", async (_label, Component, name) => {
    renderLight(<Component range={{ params: {}, picker: null }} />, { user: "admin" });
    if (name !== "commission") {
      expect(await screen.findByText("其中：返点")).toBeInTheDocument();
    }
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenLastCalledWith(name, expect.objectContaining({ sort_desc: true })));
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenLastCalledWith(name, expect.objectContaining({ sort_desc: false })));
  });
  it.each([
    ["月度经营损益", MonthlyPnl, "monthlyPnl", "所选区间无数据"],
    ["业务级损益", BusinessPnl, "businessPnl", "所选区间无业务数据"],
    ["订单利润", OrderProfit, "orderProfit", "所选区间无订单"],
  ] as const)("%s 区分请求失败和空数据", async (_title, Component, apiName, emptyText) => {
    vi.mocked(reportsApi[apiName]).mockRejectedValueOnce(new Error("请求失败"));
    renderLight(<Component range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("报表数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.queryByText(emptyText)).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    expect(await screen.findByText(emptyText)).toBeInTheDocument();
  });

  it.each([
    ["经营损益", MonthlyPnl, "monthlyPnl", { items: [{}], total: {} }, "所选区间无数据"],
    ["月度净利润汇总异常", MonthlyPnl, "monthlyPnl", { items: [], total: { ...emptyMonthlyAmounts, net_profit: "0.001" } }, "所选区间无数据"],
    ["月度工作室净收支缺失", MonthlyPnl, "monthlyPnl", { items: [{ ...emptyMonthlyAmounts, month: "2026-11", studio_net: null }], total: emptyMonthlyAmounts }, "所选区间无数据"],
    ["每单净利润缺失", OrderProfit, "orderProfit", { items: [{ income: "100", cost: "20", rebate: "0", net_profit: "80", personnel_cost: "10" }], total: { income: "100", cost: "20", rebate: "0", net_profit: "80" } }, "所选区间无订单"],
    ["业务分析", BusinessPnl, "businessPnl", { items: null, total: {} }, "所选区间无业务数据"],
    ["订单利润汇总金额缺失", OrderProfit, "orderProfit", { items: [], total: { income: "0", cost: "0", rebate: "0" } }, "所选区间无订单"],
    ["订单利润明细金额异常", OrderProfit, "orderProfit", { items: [{ order_id: 1, income: "100", cost: "20", rebate: "0", net_profit: "异常" }], total: { income: "100", cost: "20", rebate: "0", net_profit: "80" } }, "所选区间无订单"],
    ["订单利润", OrderProfit, "orderProfit", { items: [] }, "所选区间无订单"],
    ["分润对账", Commission, "commission", { total: { order_count: 1 }, order_groups: [{}] }, "所选区间无分润记录"],
  ] as const)("%s 加载不完整时可重试并查看当前期间结果", async (_, Component, apiName, response, emptyText) => {
    vi.mocked(reportsApi[apiName]).mockResolvedValueOnce(response as never);
    renderLight(<Component range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("报表数据不完整，请重新加载")).toBeVisible();
    expect(screen.queryByText(emptyText)).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText(emptyText)).toBeVisible();
  });

  it("手机每日经营说明分列呈现指标，选择团队后补充归属范围", async () => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [] });
    const daily = (teamId: number | null) => <DailyPnl range={{ params: {}, picker: null }}
      teamId={teamId} teamFilter={null} onSelectDay={vi.fn()} />;
    const { rerender } = renderLight(daily(null), { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "30日趋势说明" }));
    const trend = await screen.findByRole("tooltip");
    expect(trend).toHaveTextContent("每次显示连续 30 天");
    expect(trend).toHaveTextContent("拖动折线逐日查看，轻点选中日期");
    expect(trend).toHaveTextContent("趋势随团队筛选同步更新");
    await ui.click(document.body);
    await ui.click(screen.getByRole("button", { name: "每日经营明细说明" }));
    const details = await screen.findByRole("tooltip", { name: /每日经营明细/ });
    expect(within(details).getAllByRole("term")).toHaveLength(7);
    expect(details).toHaveTextContent("订单净利润−工作室净收支");
    expect(details).toHaveTextContent("工作室支出−工作室收入");
    expect(details).toHaveTextContent("点击日期，可查看当天的分润排行榜");
    expect(details).not.toHaveTextContent("入库操作人当前所属团队");
    rerender(daily(2));
    expect(await screen.findByText(/按入库操作人当前所属团队统计/)).toBeVisible();
  });

  it("手机每日经营本期首开合并查询，明细按期间截取且趋势截至今天", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 27, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const query = vi.mocked(reportsApi.dailyPnl).mockResolvedValue({
      items: ["2027-01-15", "2026-12-27", "2026-12-16", "2026-12-15"].map(date => ({
        date, order_count: 1, recognized_order_count: 1, inbound_order_count: 1, outbound_order_count: 1,
        inbound_occupied: "10", outbound_profit: "9", order_net_profit: "9", studio_net: "0", operating_profit: "9", recognized_income: "19", recognized_expense: "10", net_profit: "9",
      })),
    });
    const range = { params: { from: "2026-12-16", to: "2027-01-15" }, picker: null };
    renderLight(<DailyPnl range={range} teamId={2} teamFilter={null} />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "查看 2026-12-27 当日明细" })).toBeVisible();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith({ from: "2026-10-29", to: "2027-01-15", team_id: 2 });
    const rows = screen.getByRole("region", { name: "每日经营明细" });
    expect(rows).toHaveTextContent("2027-01-15");
    expect(rows).toHaveTextContent("2026-12-16");
    expect(rows).not.toHaveTextContent("2026-12-15");
  });

  it("手机每日经营拖动折线时逐日移动，跨区间接续且不改变团队和明细期间", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 27, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const query = vi.mocked(reportsApi.dailyPnl).mockImplementation(async params => ({
      items: params?.to && params.to !== "2026-12-15" ? Array.from({ length: 60 }, (_, i) => ({
        date: dayjs(params.to).subtract(i, "day").format("YYYY-MM-DD"),
        order_count: 1, recognized_order_count: 1, inbound_order_count: 2, outbound_order_count: 1,
        inbound_occupied: "30.00", outbound_profit: String(60 - i), order_net_profit: String(60 - i), studio_net: "0", operating_profit: String(60 - i), recognized_income: "80.00",
        recognized_expense: "20.00", net_profit: "60.00",
      })) : [],
    }));
    const range = { params: { from: "2026-11-16", to: "2026-12-15" }, picker: null };
    renderLight(<DailyPnl range={range} teamId={2} teamFilter={null} />, { user: "admin" });
    const plot = await screen.findByRole("img", { name: /已核算订单利润趋势/ });
    expect(screen.queryByLabelText("趋势截止日")).toBeNull();
    expect(screen.queryByText("截至所选期末")).toBeNull();
    // 90% 为绘图区，30 个点间隔 29 格，此处每格 9px。
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 290, 175));
    function pointer(type: string, dx: number, dy = 0) {
      const event = new MouseEvent(type, { bubbles: true, clientX: 40 + dx, clientY: 90 + dy });
      Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true });
      fireEvent(plot, event);
    }
    const expectEnd = (day: string) => {
      expect(screen.getByRole("button", { name: "查看 " + day + " 当日明细" })).toBeVisible();
      const days = plot.querySelector("desc")?.textContent?.split("；");
      expect(days).toHaveLength(30);
      expect(days?.[29]).toContain(day);
      expect(screen.getByText(day + "：")).toBeVisible();
    };
    pointer("pointerdown", 0);
    pointer("pointermove", 40, 110);
    pointer("pointerup", 40, 110);
    expectEnd("2026-12-27");
    pointer("pointerdown", 0);
    pointer("pointermove", 9);
    expectEnd("2026-12-26");
    expect(plot.querySelector("desc")).toHaveTextContent("2026-11-27：30.00");
    pointer("pointermove", 18);
    expectEnd("2026-12-25");
    pointer("pointerup", 18);
    fireEvent.click(plot, { detail: 1, clientX: 58 });
    expectEnd("2026-12-25");
    expect(query).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("回到今天")).toBeNull();
    pointer("pointerdown", 0);
    pointer("pointermove", 180);
    pointer("pointerup", 180);
    expectEnd("2026-12-05");
    await waitFor(() => expect(query).toHaveBeenLastCalledWith({ from: "2026-08-30", to: "2026-10-28", team_id: 2 }));
    pointer("pointerdown", 0);
    pointer("pointermove", 108);
    pointer("pointerup", 108);
    expectEnd("2026-11-23");
    expect(plot.querySelector("desc")).toHaveTextContent("2026-10-25：57.00");
    fireEvent.click(plot, { clientX: 15 });
    fireEvent.click(screen.getByRole("button", { name: "查看 2026-10-25 当日明细" }));
    const detail = await screen.findByRole("dialog");
    expect(detail).toHaveTextContent("57.00");
    fireEvent.click(within(detail).getByRole("button", { name: /关闭|Close/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.wheel(plot, { deltaX: -1 });
    expect(screen.getByRole("button", { name: "查看 2026-10-25 当日明细" })).toBeVisible();
    pointer("pointerdown", 0);
    pointer("pointermove", -360);
    pointer("pointerup", -360);
    expectEnd("2026-12-27");
    pointer("pointermove", 20);
    fireEvent.wheel(plot, { deltaX: -9, deltaY: 0 });
    expectEnd("2026-12-26");
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.filter(([params]) => params?.from === range.params.from)).toHaveLength(1);
  });

  it.each([false, true])("单日业绩排行无记录时查看全部时间，同时取消单日和期间限制，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    const date = currentReportPeriod().from;
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [{ date, order_count: 1, recognized_order_count: 1,
      inbound_order_count: 1, inbound_occupied: "50", outbound_order_count: 1, outbound_profit: "50", order_net_profit: "50", studio_net: "0", operating_profit: "50",
      recognized_income: "100", recognized_expense: "50", net_profit: "50" }] });
    function Daily() {
      const state = useBusinessPeriod();
      return state.ready ? <DailyCenter range={{ params: state.period ?? {}, picker: null, showAll: state.useAllPeriods }} /> : null;
    }
    renderLight(<Daily />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: date }));
    await ui.click(screen.getByRole("tab", { name: "业绩排行榜" }));
    await ui.click(await screen.findByRole("button", { name: "查看全部时间" }));
    expect(screen.getByLabelText("当前排行范围")).toHaveTextContent("全部期间");
    expect(reportsApi.analysis).toHaveBeenLastCalledWith("ranking", { limit: 20, offset: 0 });
    await ui.click(screen.getByRole("tab", { name: "分润排行榜" }));
    expect(reportsApi.commission).toHaveBeenLastCalledWith({ all_people: true, limit: 1, offset: 0 });
  });

  it("每日明细隐藏期间切换统计周期，返回后退出旧日期的已核算订单", async () => {
    const date = "2026-11-20";
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [{ date, order_count: 1, recognized_order_count: 1,
      inbound_order_count: 1, inbound_occupied: "50", outbound_order_count: 1, outbound_profit: "50", order_net_profit: "50", studio_net: "0", operating_profit: "50",
      recognized_income: "100", recognized_expense: "50", net_profit: "50" }] });
    const daily = (day: string) => <DailyCenter range={{ params: { from: day, to: day }, picker: null }} />;
    const view = renderLight(daily(date), { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "50.00" }));
    await screen.findByRole("button", { name: "返回每日明细" });
    await ui.click(screen.getByRole("tab", { name: "分润排行榜" }));
    await ui.click(screen.getByRole("tab", { name: "每日明细" }));
    expect(screen.getByRole("button", { name: "返回每日明细" })).toBeVisible();
    await ui.click(screen.getByRole("tab", { name: "分润排行榜" }));
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [] });
    view.rerender(daily("2026-12-20"));
    await ui.click(screen.getByRole("tab", { name: "每日明细" }));
    expect(screen.queryByRole("button", { name: "返回每日明细" })).toBeNull();
    expect(await screen.findByText("所选区间无经营数据")).toBeVisible();
  });

  it("每日经营清空团队筛选保留统计期间", async () => {
    const clearTeam = vi.fn();
    const teamFocus = { current: null as HTMLButtonElement | null };
    const showAll = vi.fn();
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [] });
    renderLight(<DailyPnl range={{ params: currentReportPeriod(), picker: null, showAll }}
      teamId={2} teamFilter={<button type="button" ref={teamFocus}>团队</button>} teamFocus={teamFocus}
      onClearTeam={clearTeam} onSelectDay={vi.fn()} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "清空团队筛选" }));
    expect(clearTeam).toHaveBeenCalledTimes(1);
    expect(showAll).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "团队" })).toHaveFocus();
  });

  it("每日经营相同失败只显示一次且一键重试明细和趋势", async () => {
    const query = vi.mocked(reportsApi.dailyPnl).mockRejectedValue(new Error("经营读取失败"));
    renderLight(<DailyPnl range={{ params: {}, picker: null }} teamId={null} teamFilter={null} onSelectDay={vi.fn()} />, { user: "admin" });
    const retry = await screen.findByRole("button", { name: "重新加载明细和趋势" });
    expect(screen.getAllByText("经营读取失败")).toHaveLength(1);
    expect(query).toHaveBeenCalledTimes(2);
    query.mockResolvedValue({ items: [] });
    await ui.click(retry);
    expect(await screen.findByText("所选区间无经营数据")).toBeVisible();
    await waitFor(() => expect(query).toHaveBeenCalledTimes(4));
    expect(screen.queryByText("经营读取失败")).toBeNull();
  });

  it("每日经营趋势失败只重试趋势", async () => {
    const query = vi.mocked(reportsApi.dailyPnl).mockImplementation(async params => {
      if (params?.from) throw new Error("趋势失败");
      return { items: [] };
    });
    renderLight(<DailyPnl range={{ params: {}, picker: null }} teamId={null} teamFilter={null} onSelectDay={vi.fn()} />, { user: "admin" });
    const retry = await screen.findByRole("button", { name: "重新加载趋势" });
    expect(await screen.findByText("所选区间无经营数据")).toBeVisible();
    query.mockResolvedValue({ items: [] });
    await ui.click(retry);
    await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    expect(query.mock.lastCall?.[0]?.from).toBeTruthy();
  });

  it.each([
    { items: null },
    { items: [{ date: "2026-11-20", inbound_occupied: "0", outbound_profit: "20", order_net_profit: "18",
      operating_profit: "20", studio_net: "0", recognized_income: "20", recognized_expense: "2", net_profit: "异常" }] },
  ])("每日经营重试后可区分明细不完整和当天无记录 %#", async invalid => {
    let detailRequests = 0;
    vi.mocked(reportsApi.dailyPnl).mockImplementation(async params => {
      if (!params?.from && ++detailRequests === 1) return invalid as never;
      return { items: [] };
    });
    renderLight(<DailyPnl range={{ params: {}, picker: null }} teamId={null} teamFilter={null} onSelectDay={vi.fn()} />, { user: "admin" });
    expect(await screen.findByText("报表数据不完整，请重新加载")).toBeVisible();
    expect(screen.queryByText("每日经营数据不可用，请重新加载")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载明细" }));
    expect(await screen.findByText("所选区间无经营数据")).toBeVisible();
    expect(detailRequests).toBe(2);
  });

  it.each([null, undefined, ""])("报表空响应 %s 显示错误，重试后允许合法空列表", async (empty) => {
    vi.mocked(reportsApi.monthlyPnl).mockResolvedValueOnce(empty as never);
    renderLight(<MonthlyPnl range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("报表响应为空，请重新加载")).toBeVisible();
    expect(screen.queryByText("所选区间无数据")).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("所选区间无数据")).toBeVisible();
  });

  it("分润对账加载和失败时订单数不显示为零", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(reportsApi.commission).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    const orderCount = screen.getByText("订单数").closest(".ui-stat") as HTMLElement;
    expect(orderCount).toHaveTextContent("-");
    await act(async () => fail(new Error("分润加载失败")));
    await screen.findByText(/分润加载失败/);
    expect(orderCount).toHaveTextContent("-");
    expect(screen.queryByText("分润数据不可用，请点击重新加载")).not.toBeInTheDocument();
  });

  it("数据中心加载中不显示数据不可用，失败后才显示不可用", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(reportsApi.dataCenter).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    renderLight(<DataCenterPanel />, { user: "admin" });
    const card = screen.getByRole("button", { name: /订单总数/ });
    expect(card).toHaveTextContent("加载中");
    expect(card).toHaveAttribute("aria-disabled", "true");
    await act(async () => fail(new Error("数据加载失败")));
    await waitFor(() => expect(card).toHaveTextContent("不可用"));
  });

  it("切换日期后旧报表请求晚返回时不会覆盖新结果", async () => {
    let finishOld!: (value: string) => void;
    let finishNew!: (value: string) => void;
    const oldRequest = new Promise<string>((resolve) => { finishOld = resolve; });
    const newRequest = new Promise<string>((resolve) => { finishNew = resolve; });
    const { result, rerender } = renderHook(({ period }) => useReport(
      () => period === "old" ? oldRequest : period === "new" ? newRequest : Promise.reject(new Error("报表加载失败")),
      [period],
    ), { initialProps: { period: "old" } });
    rerender({ period: "new" });
    await act(async () => { finishNew("新周期数据"); await newRequest; });
    expect(result.current.data).toBe("新周期数据");
    await act(async () => { finishOld("旧周期数据"); await oldRequest; });
    expect(result.current.data).toBe("新周期数据");
    expect(result.current.loading).toBe(false);
    rerender({ period: "failed" });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.data).toBeNull();
  });

  it("跳转传入本期日期后跨月仍自动滚期", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 10, 20, 12));
      vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
      const { result, unmount } = renderHook(() => useBusinessPeriod(), { wrapper: BusinessPeriodProvider });
      await act(async () => { await Promise.resolve(); });
      act(() => result.current.setPeriod({ from: "2026-11-16", to: "2026-12-15" }));
      vi.setSystemTime(new Date(2026, 11, 16, 12));
      await act(async () => { window.dispatchEvent(new Event("focus")); await Promise.resolve(); });
      expect(result.current.period).toEqual({ from: "2026-12-16", to: "2027-01-15" });
      act(() => result.current.setPeriod({ from: "2026-10-16", to: "2026-11-15" }));
      vi.setSystemTime(new Date(2027, 0, 16, 12));
      await act(async () => { window.dispatchEvent(new Event("focus")); await Promise.resolve(); });
      expect(result.current.period).toEqual({ from: "2026-10-16", to: "2026-11-15" });
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("经营概况切回保留面板并刷新，隐藏时不重复读取", async () => {
    renderLight(<ReportsPage />, { user: "admin" });
    const overview = await screen.findByRole("tabpanel", { name: "经营概况" });
    await waitFor(() => expect(reportsApi.dataCenter).toHaveBeenCalledTimes(1));
    const content = overview.firstElementChild;
    await gotoTab("经营损益");
    expect(reportsApi.dataCenter).toHaveBeenCalledTimes(1);
    expect(content).toBeInTheDocument();
    await gotoTab("经营概况");
    await waitFor(() => expect(reportsApi.dataCenter).toHaveBeenCalledTimes(2));
    expect(overview.firstElementChild).toBe(content);
  });

  it("只加载当前入口的报表，切回我的收益时不重拉原标签", async () => {
    const { rerender } = renderLight(<ReportsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "经营损益" });
    await waitFor(() => expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(reportsApi.monthlyPnl)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.businessPnl)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.commission)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.orderProfit)).not.toHaveBeenCalled();
    expect(vi.mocked(poolsApi.list)).not.toHaveBeenCalled();
    rerender(<ReportsPage active={false} />);
    vi.mocked(reportsApi.monthlyPnl).mockClear();
    vi.mocked(reportsApi.businessPnl).mockClear();
    rerender(<ReportsPage active initialReportTab="my-earnings" initialReportFrom="2020-01-01" initialReportTo="2020-01-31" />);
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalledWith({
      from: "2020-01-01", to: "2020-01-31", mine: true, ...firstReportPage,
    }));
    expect(vi.mocked(reportsApi.monthlyPnl)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.businessPnl)).not.toHaveBeenCalled();
  });

  it("日期筛选提供本期和上期快捷入口，账期按每月16日至次月15日计算", async () => {
    expect(currentReportPeriod(dayjs("2026-11-16"))).toEqual({ from: "2026-11-16", to: "2026-12-15" });
    expect(previousReportPeriod(dayjs("2026-11-16"))).toEqual({ from: "2026-10-16", to: "2026-11-15" });
    expect(currentReportPeriod(dayjs("2026-11-20"), 10)).toEqual({ from: "2026-11-10", to: "2026-12-09" });
    expect(currentReportPeriod(dayjs("2028-02-28"), 31)).toEqual({ from: "2028-01-31", to: "2028-02-28" });
    expect(currentReportPeriod(dayjs("2028-02-29"), 31)).toEqual({ from: "2028-02-29", to: "2028-03-30" });
    expect(previousReportPeriod(dayjs("2028-02-29"), 31)).toEqual({ from: "2028-01-31", to: "2028-02-28" });
    renderLight(<ReportsPage />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "本期" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上期" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "经营总览" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "经营总览" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "筛选" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("报表日期区间")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(reportsApi.dataCenter).toHaveBeenLastCalledWith(undefined));
    await ui.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(reportsApi.dataCenter).toHaveBeenLastCalledWith(currentReportPeriod()));
  });

  it("我的收益不依赖全员员工目录", async () => {
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工目录不可用"));
    renderLight(<Commission range={{ params: {}, picker: null }} mine />, { user: "admin" });
    await waitFor(() => expect(reportsApi.commission).toHaveBeenCalledWith(expect.objectContaining({ mine: true })));
    expect(employeesApi.list).not.toHaveBeenCalled();
    expect(screen.queryByText(/员工目录加载失败/)).not.toBeInTheDocument();
  });

  it("非全量数据范围的用户只能查看并导出自己的分润", async () => {
    renderLight(<ReportsPage initialReportTab="commission" />, { user: "operator" });
    await waitFor(() => expect(reportsApi.commission).toHaveBeenCalledWith(expect.objectContaining({ mine: true })));
    expect(reportsApi.commission).not.toHaveBeenCalledWith(expect.objectContaining({ all_people: true }));
    expect(screen.queryByText("全员分润", { selector: ".ant-segmented-item-label" })).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(reportsApi.exportCsv).toHaveBeenCalledWith("commission", expect.objectContaining({ mine: true })));
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [{ date: "2026-11-20", order_count: 1, recognized_order_count: 1, inbound_order_count: 1, inbound_occupied: "50", outbound_order_count: 1, outbound_profit: "50", order_net_profit: "50", studio_net: "0", operating_profit: "50", recognized_income: "100", recognized_expense: "50", net_profit: "50" }] });
    await gotoTab("每日经营");
    await gotoTab("分润排行榜");
    expect(await screen.findByText(/全员分润排行榜仅对有全员数据权限的用户开放/)).toBeVisible();
    expect(reportsApi.commission).not.toHaveBeenCalledWith(expect.objectContaining({ all_people: true }));
  });

  it("非管理员获得全部数据范围后可查看全员分润", async () => {
    vi.spyOn(client, "login").mockResolvedValueOnce({ id: 8, username: "manager", role: "OPERATOR", display_name: "负责人", owner_scope: "ALL" });
    function Login() {
      const { login } = useSession();
      return <button onClick={() => void login("manager", "password")}>登录负责人</button>;
    }
    renderLight(<><Login /><ReportsPage initialReportTab="commission" /></>, { user: "operator" });
    await waitFor(() => expect(reportsApi.commission).toHaveBeenCalledWith(expect.objectContaining({ mine: true })));
    await ui.click(screen.getByRole("button", { name: "登录负责人" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith(expect.objectContaining({ all_people: true })));
    expect(screen.getByText("全员分润", { selector: ".ant-segmented-item-label" })).toBeInTheDocument();
  });

  it("有报表权限时可在我的收益和全员分润间切换，导出与当前视图一致", async () => {
    renderLight(<ReportsPage initialReportTab="my-earnings" />, { user: "admin" });
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true })));
    expect(screen.getByRole("tab", { name: "分润对账" })).toHaveAttribute("aria-selected", "true");
    expect(vi.mocked(reportsApi.monthlyPnl)).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith("commission", expect.objectContaining({ mine: true })));
    expect(vi.mocked(reportsApi.exportCsv)).not.toHaveBeenCalledWith("commission", expect.objectContaining({ all_people: true }));
    await ui.click(screen.getByText("全员分润", { selector: ".ant-segmented-item-label" }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ all_people: true })));
    const commissionCalls = vi.mocked(reportsApi.commission).mock.calls;
    expect(commissionCalls[commissionCalls.length - 1]?.[0]).not.toHaveProperty("mine");
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenLastCalledWith("commission", expect.objectContaining({ all_people: true })));
    await ui.click(screen.getByText("我的收益", { selector: ".ant-segmented-item-label" }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true })));
  });

  it("分润员工目录失败时可单独重试，不重拉报表", async () => {
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工目录不可用"));
    renderLight(<ReportsPage initialReportTab="commission" />, { user: "admin" });
    const alert = (await screen.findByText(/员工目录加载失败/)).closest('[role="alert"]') as HTMLElement;
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalledTimes(1));
    await ui.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/员工目录加载失败/)).not.toBeInTheDocument());
    expect(vi.mocked(reportsApi.commission)).toHaveBeenCalledTimes(1);
  });

  it("分润列配置同步作用于展开的人员明细", async () => {
    act(() => updateListColumnScope({ code: "RPT_COMMISSION", label: "分润对账", columns: [] }));
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([{
      order_id: 10, order_no: "HS0001", inventory_date: "2026-10-02", outbound_date: "2026-10-04",
      profit_base: "100.00", orders: [{ user_id: 1, user_name: "张三", order_id: 10, order_no: "HS0001", profit_base: "100.00", rate: "10.00" }],
    }], { order_count: 1, profit_base: "100.00" }));
    renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /展开.*HS0001/ }));
    const detail = document.querySelector(".commission-detail-table") as HTMLElement;
    expect(within(detail).getByText("张三")).toBeInTheDocument();
    expect(within(detail).getByText("10.00%")).toBeInTheDocument();

    act(() => updateListColumnScope({
      code: "RPT_COMMISSION", label: "分润对账", columns: [
        { key: "user_name", label: "分润人员", locked: false, is_visible: false, sort_order: 0 },
        { key: "profit_base", label: "分润基数", locked: false, is_visible: true, sort_order: 10 },
        { key: "rate", label: "分润比例", locked: false, is_visible: false, sort_order: 20 },
      ],
    }));
    await waitFor(() => expect(screen.queryByRole("columnheader", { name: "分润人员" })).not.toBeInTheDocument());
    expect(screen.getByRole("columnheader", { name: "订单号" })).toBeInTheDocument();
    expect(within(detail).queryByText("张三")).not.toBeInTheDocument();
    expect(within(detail).queryByText("10.00%")).not.toBeInTheDocument();
    expect(within(detail).getByText("100.00")).toBeInTheDocument();
    act(() => updateListColumnScope({ code: "RPT_COMMISSION", label: "分润对账", columns: [] }));
  });

  it("从历史周期进入我的收益时首次请求就使用指定周期", async () => {
    renderLight(
      <ReportsPage initialReportTab="my-earnings" initialReportFrom="2020-01-01" initialReportTo="2020-01-31" />,
      { user: "admin" },
    );

    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalled());
    expect(vi.mocked(reportsApi.commission).mock.calls).toEqual([
      [{ from: "2020-01-01", to: "2020-01-31", mine: true, ...firstReportPage }],
    ]);
    const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2020-02-01", "2020-02-29");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith({
      from: "2020-02-01", to: "2020-02-29", mine: true, ...firstReportPage,
    }));
    vi.mocked(optionSetsApi.get).mockRejectedValueOnce(new Error("配置加载失败"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByText("当期配置读取失败，请重试")).toBeVisible();
    vi.mocked(reportsApi.commission).mockClear();
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalled());
    expect(vi.mocked(reportsApi.commission).mock.calls).toEqual([
      [{ from: "2020-02-01", to: "2020-02-29", mine: true, ...firstReportPage }],
    ]);
  });

  it("切回我的收益时不按上次的全员口径或周期请求", async () => {
    const { rerender } = renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("分润对账");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalled());
    rerender(<ReportsPage active={false} />);
    vi.mocked(reportsApi.commission).mockClear();

    rerender(<ReportsPage active initialReportTab="my-earnings" initialReportFrom="2020-01-01" initialReportTo="2020-01-31" />);
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalled());
    expect(vi.mocked(reportsApi.commission).mock.calls).toEqual([
      [{ from: "2020-01-01", to: "2020-01-31", mine: true, ...firstReportPage }],
    ]);
    rerender(<ReportsPage active={false} />);
    vi.mocked(reportsApi.commission).mockClear();
    rerender(<ReportsPage active />);
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenCalled());
    expect(vi.mocked(reportsApi.commission).mock.calls).toEqual([
      [{ from: "2020-01-01", to: "2020-01-31", all_people: true, ...firstReportPage }],
    ]);
  });

  it.each([
    ["空响应"],
    ["请求失败"],
  ])("周期配置%s时阻止报表加载并支持重试", async (failure) => {
    if (failure === "请求失败") vi.mocked(optionSetsApi.get).mockRejectedValueOnce(new Error("配置加载失败"));
    else vi.mocked(optionSetsApi.get).mockResolvedValueOnce(undefined as never);
    renderLight(<ReportsPage />, { user: "admin" });

    expect(await screen.findByText("当期配置读取失败，请重试")).toBeVisible();
    expect(vi.mocked(reportsApi.dataCenter)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.monthlyPnl)).not.toHaveBeenCalled();
    expect(vi.mocked(reportsApi.businessPnl)).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenCalled());
  });

  it.each([
    [{ value: "start_day", label: "1e1" }],
    [{ value: "start_day", label: " 10 " }],
    [{ value: "start_day", label: "+10" }],
    [{ value: "start_day", label: "10\n" }],
    [{ value: "start_day", label: "10" }, { value: "start_day", label: "16" }],
  ])("周期配置格式不合法时不启用周期", async (...options) => {
    vi.mocked(optionSetsApi.get).mockResolvedValueOnce({ options } as never);
    const { result } = renderHook(() => useBusinessPeriod(), { wrapper: BusinessPeriodProvider });
    await waitFor(() => expect(result.current.error).toBe("当期配置读取失败，请重试"));
    expect(result.current.ready).toBe(false);
  });

  it("我的收益显示分润人员的真实姓名", async () => {
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([{
      order_id: 1,
      order_no: "HS-2026-0001",
      profit_base: "100.00",
      orders: [{
        user_id: 7,
        order_id: 1,
        order_no: "HS-2026-0001",
        profit_base: "100.00",
        rate: "100.00",
      }],
    }], { order_count: 1, profit_base: "100.00" }));

    renderLight(<ReportsPage initialReportTab="my-earnings" />, { user: "admin" });

    expect(await screen.findByText("业务同事")).toBeInTheDocument();
    expect(screen.queryByText("人员7")).not.toBeInTheDocument();
  });

  it("FE-260：分润对账可以按人员筛选并传递 user_id", async () => {
    resolveMock(vi.mocked(reportsApi.commission), {
      ...commissionResponse([], { order_count: 0, profit_base: "0" }),
      people: [{ user_id: 9, user_name: "离职同事", is_active: false }],
    });
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("分润对账");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ all_people: true, ...currentReportPeriod() })));
    await waitFor(() => expect(vi.mocked(employeesApi.list)).toHaveBeenCalled());
    const personComboboxes = await screen.findAllByRole("combobox");
    const personFilter = personComboboxes[personComboboxes.length - 1] as HTMLElement;
    await ui.click(personFilter);
    expect(await screen.findByText("全部", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    await ui.click(await screen.findByText("业务同事", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ all_people: true, user_id: 7, ...currentReportPeriod() })));
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith(
      "commission", expect.objectContaining({ all_people: true, user_id: 7 }),
    ));
    await ui.click(personFilter);
    await ui.click(await screen.findByText("离职同事（已停用）", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ all_people: true, user_id: 9, ...currentReportPeriod() })));
    resolveMock(vi.mocked(reportsApi.commission), {
      ...commissionResponse([], { order_count: 0, profit_base: "0" }), people: [],
    });
    const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2026-01-01", "2026-01-31");
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith(expect.objectContaining({ user_id: 9, from: "2026-01-01", to: "2026-01-31" })));
    expect(await within(pane).findByTitle("离职同事（已停用）")).toBeInTheDocument();
  });

  it("经营中心展示业务分析与各报表入口", async ({ onTestFinished }) => {
    // 固定在明细所在账期内，核对趋势和明细共用一次读取。
    vi.setSystemTime(new Date(2026, 10, 22, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const today = dayjs().format("YYYY-MM-DD");
    const trendFrom = dayjs().subtract(29, "day").format("YYYY-MM-DD");
    const rows = [
      { date: "2026-11-20", order_count: 2, recognized_order_count: 1, inbound_order_count: 2, inbound_occupied: "100.00", outbound_order_count: 1, outbound_profit: "100.00", order_net_profit: "100.00", studio_net: "0", operating_profit: "100.00", recognized_income: "200.00", recognized_expense: "100.00", net_profit: "100.00", new_customer_count: 2, new_lead_count: 3 },
      { date: "2026-11-19", order_count: 1, recognized_order_count: 1, inbound_order_count: 1, inbound_occupied: "60.00", outbound_order_count: 1, outbound_profit: "40.00", order_net_profit: "40.00", studio_net: "0", operating_profit: "40.00", recognized_income: "100.00", recognized_expense: "60.00", net_profit: "40.00" },
    ];
    vi.mocked(reportsApi.dailyPnl).mockImplementation(async (params) => {
      if (params?.team_id === 2) return { items: rows };
      return { items: [{ ...rows[0], date: today, outbound_profit: "-20.00" }, { ...rows[0], outbound_profit: "0" }, rows[1]] };
    });
    resolveMock(vi.mocked(reportsApi.commission), { ...commissionResponse([], { order_count: 3, profit_base: "60.00" }), people: [{ user_id: 1, user_name: "甲", is_active: true }, { user_id: 2, user_name: "乙", is_active: true }, { user_id: 3, user_name: "丙", is_active: true }],
      people_summary: [{ user_id: 1, user_name: "甲", order_count: 1, profit_base: "50.00" }, { user_id: 2, user_name: "乙", order_count: 1, profit_base: "30.00", months: [{ month: "2026-11", amount: "30.00", count: 1 }] }, { user_id: 3, user_name: "丙", order_count: 1, profit_base: "-20.00" }], pending_order_count: 1, unconfigured_order_count: 0 });
    // 这里核对主动打开时的请求。空闲预读由下方独立用例覆盖。
    vi.stubGlobal("requestIdleCallback", () => 1);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    renderLight(<ReportsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "经营损益" });
    expect(Array.from(screen.getAllByRole("tab")).map((tab) => tab.textContent)).toEqual([
      "经营总览", "业务分析", "资金与库存", "人员业绩", "人员薪资", "投资与收益",
      "经营概况", "每日经营", "经营损益",
    ]);
    for (const label of ["经营损益", "经营概况", "人员业绩", "经营总览", "业务分析", "每日经营"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("tab", { name: "月度损益" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "业务损益" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "资金日报" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "审计记录" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "库存 R1" })).not.toBeInTheDocument();
    act(() => updateListColumnScope({ code: "RPT_ANALYSIS_RANKING", label: "业绩排行榜", columns: [],
      view: { page_size: 50, widths: {}, keywords: [], marks: {} } }));
    onTestFinished(() => updateListColumnScope({ code: "RPT_ANALYSIS_RANKING", label: "业绩排行榜", columns: [] }));
    expect(reportsApi.analysis).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "人员业绩" }));
    expect(reportsApi.analysis).toHaveBeenCalledWith("ranking", expect.objectContaining({ limit: 50, offset: 0 }));
    await gotoTab("经营总览");
    await gotoTab("每日经营");
    expect(await screen.findByRole("row", { name: /2026-11-22/ })).toBeVisible();
    expect(reportsApi.dailyPnl).toHaveBeenCalledTimes(1);
    expect(reportsApi.dailyPnl).toHaveBeenCalledWith({ from: trendFrom, to: currentReportPeriod().to });
    expect(screen.getByRole("button", { name: "近30日趋势说明" })).toBeInTheDocument();
    const help = screen.getByRole("button", { name: "每日经营明细说明" });
    expect(help.closest("h3")).toHaveTextContent("明细");
    const description = "入库资金占用为当日入库且当前在库订单的累计支出减收入，不含押金收支。出库订单按实际出库日统计，已核算订单按利润核算日统计，未结束的分期暂不计入。新增客户和需求按创建日期统计。经营利润 = 订单利润 − 工作室净收支。工作室净收支 = 工作室支出 − 工作室收入。净利润 = 订单净利润 − 工作室净收支，订单净利润 = 订单利润 − 人员分润。点击日期查看当天分润排行榜。";
    expect(screen.queryByText(description)).not.toBeInTheDocument();
    await ui.hover(help);
    expect(await screen.findByText(description)).toBeVisible();
    await ui.unhover(help);
    const trend = await screen.findByRole("img", { name: "近30日已核算订单利润趋势" });
    expect(screen.getByLabelText("趋势截止日")).toBeVisible();
    expect(trend.querySelectorAll("circle")).toHaveLength(30);
    expect(trend.querySelector("desc")).toHaveTextContent("2026-11-20：0.00");
    expect(trend.querySelector("desc")).toHaveTextContent(`${today}：-20.00`);
    expect(trend.querySelector("desc")).toHaveTextContent(`${trendFrom}：0.00`);
    vi.spyOn(trend, "getBoundingClientRect").mockReturnValue({ left: 0, width: 1000 } as DOMRect);
    fireEvent.pointerMove(trend, { clientX: 980 });
    expect(screen.getByText(`${today}：-20.00 元`)).toBeVisible();
    expect(trend.querySelector(".daily-trend__cursor")).toBeInTheDocument();
    fireEvent.pointerLeave(trend);
    expect(screen.queryByText(`${today}：-20.00 元`)).not.toBeInTheDocument();
    fireEvent.pointerDown(trend, { clientX: 980, pointerType: "touch" });
    expect(screen.getByText(`${today}：-20.00 元`)).toBeVisible();
    fireEvent.pointerLeave(trend, { pointerType: "touch" });
    expect(screen.getByText(`${today}：-20.00 元`)).toBeVisible();
    await ui.click(screen.getByRole("combobox", { name: "趋势指标" }));
    expect(screen.queryByText("当日入库、至今仍占用")).toBeNull();
    await ui.click(await screen.findByText("入库 / 出库", { selector: ".ant-select-item-option-content" }));
    expect(screen.getByRole("img", { name: "近30日入库 / 出库趋势" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^筛选/ })).toBeNull();
    await ui.click(screen.getByRole("combobox", { name: "团队筛选" }));
    await ui.click(await screen.findByText("测试团队", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(reportsApi.dailyPnl).toHaveBeenCalledWith({ from: trendFrom, to: currentReportPeriod().to, team_id: 2 }));
    expect(reportsApi.dailyPnl).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("combobox", { name: "团队筛选" }).closest(".ant-select")).toBeVisible();
    for (const label of ["入库订单", "入库资金占用", "出库订单", "已核算订单利润", "新增客户数", "新增需求数"]) expect(await screen.findByRole("columnheader", { name: label })).toBeVisible();
    const dailyRow = screen.getByRole("row", { name: /2026-11-19/ });
    await ui.click(within(dailyRow).getByRole("button", { name: "40.00" }));
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenCalledWith(expect.objectContaining({
      from: "2026-11-19", to: "2026-11-19", team_id: 2,
    })));
    await ui.click(screen.getByRole("button", { name: "返回每日明细" }));
    await gotoTab("分润排行榜");
    expect(screen.getByRole("combobox", { name: "团队筛选" })).toBeEnabled();
    const ranking = await screen.findByRole("region", { name: "分润排行榜" });
    expect(within(ranking).getByRole("button", { name: "分润排行榜说明" })).toBeInTheDocument();
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ ...currentReportPeriod(), team_id: 2, all_people: true, limit: 1, offset: 0 }));
    expect(within(ranking).getByRole("heading", { name: "分润排行榜 · 所选期间" })).toBeVisible();
    expect(within(ranking).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["甲（1 单）：50.00", "乙（1 单）：30.00", "丙（1 单）：-20.00"]);
    expect(ranking).toHaveTextContent("当前团队全部人员：待调整 1 单");
    const positive = within(ranking).getByRole("img", { name: "甲 分润 50.00" });
    const negative = within(ranking).getByRole("img", { name: "丙 分润 -20.00" });
    const zero = Number(positive.querySelector("line")?.getAttribute("x1"));
    expect(Number(positive.querySelector("rect")?.getAttribute("x"))).toBeCloseTo(zero);
    expect(Number(negative.querySelector("rect")?.getAttribute("x"))).toBeLessThan(zero);
    await ui.click(screen.getByRole("combobox", { name: "人员筛选" }));
    await ui.click(await screen.findByText("乙", { selector: ".ant-select-item-option-content" }));
    expect(within(ranking).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(ranking).getByRole("region", { name: "个人已确认分润月度走势" })).toBeVisible();
    expect(ranking).not.toHaveTextContent("待调整 1 单");
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([
      { order_id: 2, order_no: "HS0002", profit_base: "30.00", orders: [] },
    ], { order_count: 1, profit_base: "30.00" }));
    await ui.click(within(ranking).getByRole("button", { name: "查看当月订单" }));
    const confirmed = (await screen.findByText("HS0002")).closest<HTMLElement>("[role=dialog]")!;
    expect(await within(confirmed).findByText("HS0002")).toBeVisible();
    expect(confirmed).toHaveTextContent(/个人分润合计\s*30.00/);
    expect(reportsApi.commission).toHaveBeenLastCalledWith({ from: currentReportPeriod().from < "2026-11-01" ? "2026-11-01" : currentReportPeriod().from, to: currentReportPeriod().to > "2026-11-30" ? "2026-11-30" : currentReportPeriod().to, team_id: 2, all_people: true,
      user_id: 2, allocation_status: "confirmed", limit: 20, offset: 0, sort_desc: true });
    fireEvent.click(confirmed.querySelector(".ant-modal-close")!);
    expect(within(ranking).queryAllByRole("listitem")).toHaveLength(0);
    await ui.click(screen.getByRole("combobox", { name: "人员筛选" }));
    await ui.click(await screen.findByText("全部人员", { selector: ".ant-select-item-option-content" }));
    expect(within(ranking).getAllByRole("listitem")).toHaveLength(3);
    await gotoTab("经营概况");
    await gotoTab("每日经营");
    await ui.click(screen.getByRole("button", { name: "2026-11-19" }));
    expect(screen.getByRole("tab", { name: "分润排行榜" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ from: "2026-11-19", to: "2026-11-19", all_people: true, limit: 1, offset: 0 }));
    const rankingCard = screen.getByRole("region", { name: "分润排行榜" }).closest(".ant-card") as HTMLElement;
    expect(antdRangeValues(rankingCard)).toEqual(["2026-11-19", "2026-11-19"]);
    await ui.click(screen.getByRole("button", { name: "查看所选期间排行" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ ...currentReportPeriod(), all_people: true, limit: 1, offset: 0 }));
    expect(antdRangeValues(rankingCard)).toEqual([currentReportPeriod().from, currentReportPeriod().to]);
    await gotoTab("每日明细");
    await ui.click(screen.getByRole("button", { name: "2026-11-19" }));
    const newRankingCard = screen.getByRole("region", { name: "分润排行榜" }).closest(".ant-card") as HTMLElement;
    await ui.click(within(newRankingCard).getByRole("button", { name: "全部" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ all_people: true, limit: 1, offset: 0 }));
    expect(antdRangeValues(newRankingCard)).toEqual(["", ""]);
    await setAntdDateRange(newRankingCard, ui, "2026-11-20", "2026-11-21");
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ from: "2026-11-20", to: "2026-11-21", all_people: true, limit: 1, offset: 0 }));
    await gotoTab("每日明细");
    await ui.click(screen.getByRole("button", { name: "2026-11-20" }));
    const lastRankingCard = screen.getByRole("region", { name: "分润排行榜" }).closest(".ant-card") as HTMLElement;
    await ui.click(within(lastRankingCard).getByRole("button", { name: "本期" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ ...currentReportPeriod(), all_people: true, limit: 1, offset: 0 }));
    expect(antdRangeValues(lastRankingCard)).toEqual([currentReportPeriod().from, currentReportPeriod().to]);
    await gotoTab("每日明细");
    await ui.click(screen.getByRole("button", { name: "2026-11-19" }));
    await gotoTab("每日明细");
    const dailyCard = screen.getByRole("button", { name: "2026-11-19" }).closest('[role="tabpanel"]') as HTMLElement;
    await ui.click(within(dailyCard).getByRole("button", { name: "上期" }));
    await ui.click(within(dailyCard).getByRole("button", { name: "本期" }));
    await gotoTab("分润排行榜");
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ ...currentReportPeriod(), all_people: true, limit: 1, offset: 0 }));
    const finalRankingCard = screen.getByRole("region", { name: "分润排行榜" }).closest(".ant-card") as HTMLElement;
    expect(antdRangeValues(finalRankingCard)).toEqual([currentReportPeriod().from, currentReportPeriod().to]);
    expect(within(finalRankingCard).queryByRole("button", { name: "查看所选期间排行" })).not.toBeInTheDocument();
  });

  it("数据中心 Tab：渲染资金统计与订单入口卡，点击入口卡跳业务中心", async () => {
    const onNavigate = vi.fn();
    renderLight(<ReportsPage onNavigate={onNavigate} />, { user: "admin" });
    await gotoTab("经营总览");
    expect((await screen.findAllByText("经营利润")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "筛选" })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /^查看(订单利润|经营损益|分润对账)$/ })).toHaveLength(0);
    await gotoTab("订单利润");
    expect(screen.getByRole("tab", { name: "订单利润" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ ...currentReportPeriod(), ...firstReportPage }));
    await gotoTab("经营总览");
    await gotoTab("经营损益");
    expect(screen.getByRole("tab", { name: "经营损益" })).toHaveAttribute("aria-selected", "true");
    await gotoTab("经营总览");
    await gotoTab("分润对账");
    expect(screen.getByRole("tab", { name: "分润对账" })).toHaveAttribute("aria-selected", "true");
    await gotoTab("经营概况");
    await ui.click(screen.getByRole("button", { name: /订单总数/ }));
    const period = currentReportPeriod();
    expect(onNavigate).toHaveBeenCalledWith(`business/ledger?from_overview=1&filters=all&trade_date_from=${period.from}&trade_date_to=${period.to}`);
  });

  it("经营中心卸载后不再下载上一会话的订单利润报表", async () => {
    const download = vi.spyOn(downloads, "downloadBlob").mockImplementation(() => undefined);
    let finish!: (file: Blob) => void;
    const pending = new Promise<Blob>((resolve) => { finish = resolve; });
    vi.mocked(reportsApi.exportCsv).mockReturnValueOnce(pending);
    const view = renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "导出" }));
    expect(reportsApi.exportCsv).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { finish(new Blob(["csv"])); await pending; });
    expect(download).not.toHaveBeenCalled();
  });

  it("订单利润页内导出按钮按统计周期导出", async () => {
    const download = vi.spyOn(downloads, "downloadBlob").mockImplementation(() => undefined);
    vi.spyOn(appMessage, "success").mockImplementation((() => undefined) as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("订单利润");
    // 报表统计周期 picker：激活 Tab 面板内的合并区间选择器（父级提升、无独立 label）
    await screen.findByRole("searchbox", { name: "订单号搜索" }, { timeout: 10_000 });
    const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2026-01-01", "2026-01-31");
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith("order-profit", { from: "2026-01-01", to: "2026-01-31", sort_desc: true }));
    expect(download).toHaveBeenCalledWith(expect.any(Blob), "订单利润明细-2026-01-01至2026-01-31.csv");
  });

  it("报表页内导出按钮无筛选也能导出并给出成功反馈", async () => {
    const successSpy = vi.spyOn(appMessage, "success").mockImplementation((() => undefined) as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("经营损益");
    const monthlyPanel = screen.getByRole("tabpanel", { name: "经营损益" });
    await ui.click(await within(monthlyPanel).findByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith("monthly-pnl", { ...currentReportPeriod(), sort_desc: true }));
    await waitFor(() => expect(successSpy).toHaveBeenCalledWith("报表已导出"));
  });

  it("反向选择日期时 RangePicker 自动换序为升序（导出拦截仅剩防御意义）", async () => {
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("订单利润");
    const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2026-12-31", "2026-01-01");
    // antd RangePicker 强制 start ≤ end：内部自动交换，UI 层不再产生反向区间。
    expect(antdRangeValues(pane)).toEqual(["2026-01-01", "2026-12-31"]);
    await ui.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith("order-profit", { from: "2026-01-01", to: "2026-12-31", sort_desc: true }));
  });
});

// —— 原 ReportsPage.details.test.tsx ——
// 同一报表页与同一份接口 mock，详情断言合并到主文件以避免重复启动 jsdom+antd。
describe("ReportsPage：各报表渲染与错误态", () => {
  it("业务级损益分别展示业务模式与业务类型", async () => {
    resolveMock(vi.mocked(reportsApi.businessPnl), reportResponse([
      { order_type: "TH", business_mode: "DISTRIBUTION", business_type: "PICKUP", order_count: 3, main_income: "800.00", cost: "300.00", main_profit: "500.00" },
      { order_type: "HS", order_count: 1, main_income: "25.00", cost: "75.00", main_profit: "-50.00" },
    ], { order_count: 4 }));
    renderLight(<BusinessPnl range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("提号（TH）")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "各业务订单利润" })).toHaveTextContent("提号500.00 元");
    const loss = screen.getByRole("button", { name: /回收.*-50.00 元/ });
    expect(Number(loss.querySelector("rect")?.getAttribute("x"))).toBeLessThan(50);
    expect(screen.queryByRole("region", { name: "订单收入与支出" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "业务模式" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "业务类型" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "已核算订单数" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "3" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "分销" })).toBeInTheDocument();
  });

  it("单月损益简化显示构成，查账限定到所选期间", async () => {
    resolveMock(vi.mocked(reportsApi.monthlyPnl), reportResponse([
      { ...emptyMonthlyAmounts, month: "2026-11", recognized_income: "40.05", recognized_expense: "80.10", net_profit: "-40.05" },
    ], emptyMonthlyAmounts));
    resolveMock(vi.mocked(reportsApi.monthlyDetails), { items: [], total: "80.10", by_source: {} });
    renderLight(<MonthlyPnl range={{ params: { from: "2026-11-03", to: "2026-11-19" }, picker: null }} />, { user: "admin" });
    await ui.click(await screen.findByText("核算收支", { exact: true }));
    const chart = screen.getByRole("region", { name: "核算收支趋势" });
    expect(within(chart).queryByRole("img", { name: "月度核算收支对比" })).toBeNull();
    await ui.click(within(chart).getByRole("button", { name: "80.10" }));
    expect(reportsApi.monthlyDetails).toHaveBeenCalledWith({ metric: "recognized_expense", from: "2026-11-03", to: "2026-11-19" });
  });

  it("经营损益与业务分析分别展示月度和业务数据", async () => {
    resolveMockOnce(vi.mocked(reportsApi.monthlyPnl), reportResponse([
      { ...emptyMonthlyAmounts, month: "2026-09", net_profit: "1475.00", sales_income: "2000.00", studio_other_income: "75.00", cost: "500.00", operating_expense: "100.00", rebate_income: "50.00", operating_profit: "1475.00" },
      { ...emptyMonthlyAmounts, month: "2026-10", net_profit: "-40.00", sales_income: "0", studio_other_income: "0", cost: "40.00", operating_expense: "0", rebate_income: "0", operating_profit: "-40.00" },
      { ...emptyMonthlyAmounts, month: "2027-01", net_profit: "10.00", sales_income: "10.00", studio_other_income: "0", cost: "0", operating_expense: "0", rebate_income: "0", operating_profit: "10.00" },
    ], emptyMonthlyAmounts));
    resolveMock(vi.mocked(reportsApi.businessPnl), reportResponse([
      { order_type: "HS", main_income: "800.00", cost: "300.00", main_profit: "500.00" },
    ], {}));
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("经营损益");
    expect((await screen.findAllByText("2026-09")).length).toBeGreaterThan(0);
    const trend = screen.getByRole("img", { name: /净利润趋势/ });
    expect(trend).toHaveTextContent("2026-10：-40.00 元");
    fireEvent.focus(trend);
    expect(trend.querySelector(".desktop-trend__tooltip")).toHaveTextContent("2026-09：1,475.00 元");
    fireEvent.keyDown(trend, { key: "ArrowRight" });
    expect(trend.querySelector(".desktop-trend__tooltip")).toHaveTextContent("2026-10：-40.00 元");
    fireEvent.keyDown(trend, { key: "Escape" });
    expect(trend.querySelector(".desktop-trend__tooltip")).toBeNull();
    expect(Array.from(screen.getByRole("img", { name: /净利润趋势/ }).querySelectorAll("circle")).map((point) => point.getAttribute("cx"))).toEqual(["30", "165", "570"]);
    expect(screen.getByRole("img", { name: /净利润趋势/ }).querySelectorAll(".profit-trend__line--gap")).toHaveLength(1);
    expect(screen.getAllByText("2,000.00").length).toBeGreaterThanOrEqual(1);
    expect(within(screen.getByRole("tabpanel", { name: "经营损益" })).getByText("工作室收入")).toBeInTheDocument();
    expect(screen.getByText("75.00")).toBeInTheDocument();
    expect(reportsApi.businessPnl).not.toHaveBeenCalled();
    await gotoTab("业务分析");
    const analysisTabs = screen.getByRole("tab", { name: "业务类型" }).closest<HTMLElement>('[role="tablist"]')!;
    expect(within(analysisTabs).getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "业务类型", "订单利润", "客户分析", "游戏分析", "渠道分析",
    ]);
    expect(await screen.findByText(/HS/)).toBeInTheDocument();
    expect(screen.getAllByText("800.00").length).toBeGreaterThanOrEqual(1);
  });

  it("P1/FE-169：订单利润只展示统一成本口径且不展示旧口径说明", async () => {
    vi.mocked(reportsApi.orderProfit).mockResolvedValueOnce(reportResponse([{
      order_id: 11, order_no: "HS-2026-0011", order_type: "HS", trade_date: "2026-11-01", status: "COMPLETED", income: "600.00", cost: "450.00", rebate: "10.00", net_profit: "160.00", personnel_cost: "0", order_net_profit: "160.00",
    }], { income: "600.00", cost: "450.00", rebate: "10.00", net_profit: "160.00" }) as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("订单利润");
    expect(await screen.findByText("HS-2026-0011")).toBeInTheDocument();
    expect(screen.getAllByText("订单支出").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("账号采购成本")).not.toBeInTheDocument();
    expect(screen.queryByText("直接成本")).not.toBeInTheDocument();
    expect(screen.queryByText(/净利 = 所有收入 − 所有支出/)).not.toBeInTheDocument();
    expect(screen.getAllByText("450.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("160.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("columnheader", { name: "核算日期" })).toBeInTheDocument();
  });
});

it("经营概况首屏返回前不排队预热其他页签，空结果也恢复预热", async ({ onTestFinished }) => {
  const idle = vi.fn((_callback: () => void) => 1);
  vi.stubGlobal("requestIdleCallback", idle);
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  onTestFinished(() => { vi.unstubAllGlobals(); });
  let finish!: (data: Awaited<ReturnType<typeof reportsApi.dataCenter>>) => void;
  vi.mocked(reportsApi.dataCenter).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  renderLight(<ReportsPage />, { user: "admin" });
  await waitFor(() => expect(reportsApi.dataCenter).toHaveBeenCalled());
  expect(idle).not.toHaveBeenCalled();
  await act(async () => finish(dataCenterSummary()));
  await waitFor(() => expect(idle).toHaveBeenCalled());
  expect(reportsApi.dailyPnl).not.toHaveBeenCalled();
  vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items: [] });
  await act(async () => { idle.mock.calls[idle.mock.calls.length - 1][0](); });
  const period = currentReportPeriod();
  const start = dayjs().subtract(29, "day").format("YYYY-MM-DD");
  expect(reportsApi.dailyPnl).toHaveBeenCalledWith({ from: start < period.from ? start : period.from, to: period.to });
});
