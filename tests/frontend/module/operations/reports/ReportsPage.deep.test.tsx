import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { ReportsPage } from "@/operations/ReportsPage";
import { ReportExportButton } from "@/operations/reports/ReportExportButton";
import { resolveMock, resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { setAntdDateRange } from "@fixtures/shared/ui/antdRange";
import { commissionResponse, dataCenterSummary, poolBalancesResponse, reportResponse } from "@fixtures/shared/api/api-responses";
import { appMessage } from "@/shared/ui/appFeedback";
import { optionSetsApi } from "@/shared/api/options.api";

import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { reportsApi } from "@/shared/api/reports.api";
let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});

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
vi.mock("@/shared/api/stocks.api");;

// 报表 DataTable 重型，替换为轻量实现（与 ReportsPage.test.tsx 一致），
// MoneyText / StatusTag / StatRow / ErrorBanner 仍用真实组件。
vi.mock("@/shared/ui", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { LightweightDataTable } = await import("@fixtures/shared/ui/LightweightDataTable");
  return { ...actual, DataTable: LightweightDataTable };
});


beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(reportsApi.analysis).mockResolvedValue([]);
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  resolveMock(vi.mocked(reportsApi.monthlyPnl), reportResponse([], {}));
  resolveMock(vi.mocked(reportsApi.commission), commissionResponse([], { order_count: 0, profit_base: "0" }));
  vi.mocked(employeesApi.list).mockResolvedValue([]);
  resolveMock(vi.mocked(reportsApi.businessPnl), reportResponse([], {}));
  resolveMock(vi.mocked(reportsApi.orderProfit), reportResponse([], { income: "0", cost: "0", rebate: "0", net_profit: "0" }));
  resolveMock(vi.mocked(reportsApi.dataCenter), dataCenterSummary());
  resolveMock(vi.mocked(reportsApi.exportCsv), new Blob(["csv"]));
  // 数据中心面板（同页挂载）：空池空单——本文件只关心报表 Tab，桩位兜底即可。
  vi.mocked(poolsApi.list).mockResolvedValue([]);
  // 空池 → 批量余额返回空 items 与零汇总（服务端聚合）。
  resolveMock(vi.mocked(poolsApi.balances), poolBalancesResponse([], { pool_count: 0, cash_balance: "0.00", available: "0.00", deposit_held: "0.00" }));
});

async function gotoTab(label: string) {
  const parent = label === "订单利润" ? "业务分析" : label === "分润对账" ? "人员业绩" : "经营总览";
  if (!screen.queryByRole("tab", { name: label })) await ui.click(screen.getByRole("tab", { name: parent }));
  await ui.click(screen.getByRole("tab", { name: label }));
}

describe("ReportsPage：其余报表 Tab 渲染与导出成功分支", () => {
  it("导出空文件时不下载、不提示成功，并允许重试", async () => {
    vi.mocked(reportsApi.exportCsv).mockResolvedValueOnce(new Blob([]));
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const failure = vi.spyOn(appMessage, "error").mockImplementation((() => undefined) as never);
    const success = vi.spyOn(appMessage, "success").mockImplementation((() => undefined) as never);
    renderLight(<ReportExportButton name="monthly-pnl" />, { user: "admin" });
    const button = screen.getByRole("button", { name: "导出" });
    await ui.click(button);
    expect(failure).toHaveBeenCalledWith("导出文件为空，请重试");
    expect(createUrl).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    await ui.click(button);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledWith("报表已导出");
  });

  it("报表导出同帧触发只发送一次并可在失败后重试", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(reportsApi.exportCsv).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    vi.spyOn(appMessage, "error").mockImplementation((() => undefined) as never);
    renderLight(<ReportExportButton name="monthly-pnl" />, { user: "admin" });
    const button = screen.getByRole("button", { name: "导出" });
    act(() => { button.click(); button.click(); });
    expect(reportsApi.exportCsv).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("导出失败")); });
    vi.mocked(reportsApi.exportCsv).mockRejectedValueOnce(new Error("再次失败"));
    await ui.click(button);
    await waitFor(() => expect(reportsApi.exportCsv).toHaveBeenCalledTimes(2));
  });

  it("分润对账：按订单汇总并展开查看每个人的分润明细", async () => {
    vi.mocked(employeesApi.list).mockResolvedValueOnce([
      { id: 1, username: "zhang", display_name: "张三", is_active: true },
    ]);
    resolveMockOnce(vi.mocked(reportsApi.commission), { ...commissionResponse([{
        order_id: 10,
        order_no: "HS-2026-0010",
        inventory_date: "2026-10-02",
        outbound_date: "2026-10-04",
        profit_base: "200.00",
        orders: [
          { user_id: 1, user_name: "张三", order_id: 10, order_no: "HS-2026-0010", profit_base: "100.00", rate: "0.10" },
          { user_id: 2, user_name: "李四", order_id: 10, order_no: "HS-2026-0010", profit_base: "100.00", rate: "0.10" },
          { user_id: null, user_name: "公司", order_id: 10, order_no: "HS-2026-0010", profit_base: "10.00", rate: "0.10" },
          { user_id: null, user_name: "未配置人员", order_id: 10, order_no: "HS-2026-0010", profit_base: null, rate: "0.10" },
        ],
      }], { order_count: 1, profit_base: "200.00" }), people: [
        { user_id: 1, user_name: "张三", is_active: true },
        { user_id: 2, user_name: "李四", is_active: false },
      ], people_summary: [{ user_id: 1, user_name: "张三", order_count: 3, profit_base: "300.00" }], pending_order_count: 2, unconfigured_order_count: 1 });
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("分润对账");
    expect(await screen.findByText("人员分润汇总")).toBeInTheDocument();
    expect(screen.getByText("300.00")).toBeInTheDocument();
    expect(screen.getByText(/待调整 2 单/)).toBeInTheDocument();
    expect(screen.getByText(/未配置 1 单/)).toBeInTheDocument();
    await screen.findAllByText("HS-2026-0010");
    expect(screen.getByText("张三、李四、未配置人员")).toBeVisible();
    expect(screen.getAllByText("HS-2026-0010")).toHaveLength(1);
    expect(screen.getByText("入库日期")).toBeInTheDocument();
    expect(screen.getByText("出库日期")).toBeInTheDocument();
    expect(screen.getByText("2026-10-02")).toBeInTheDocument();
    expect(screen.getByText("2026-10-04")).toBeInTheDocument();
    expect(screen.queryByText("分润基数")).toBeNull();
    await ui.click(screen.getByRole("button", { name: /展开.*HS-2026-0010/ }));
    expect(await screen.findByText("分润金额")).toBeInTheDocument();
    expect(screen.queryByText("分润基数")).toBeNull();
    expect(document.querySelector(".commission-detail-container")).toBeInTheDocument();
    expect(screen.getByText("张三")).toBeInTheDocument();
    expect(screen.getByText("李四")).toBeInTheDocument();
    expect(screen.getByText("公司")).toBeInTheDocument();
    expect(screen.getAllByText("0.10%")).toHaveLength(4); // 展开明细的比例列
    expect(screen.getAllByText("分润合计")).toHaveLength(2); // StatRow label + table header
    expect(screen.queryByText("应付合计")).toBeNull();
    expect(screen.queryByText("已付合计")).toBeNull();
    expect(screen.queryByText("差异")).toBeNull();
  });

  it("分润对账：只消费订单分组契约，不回退旧明细", async () => {
    resolveMockOnce(vi.mocked(reportsApi.commission), commissionResponse([], { order_count: 0, profit_base: "0.00" }));
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("分润对账");
    await waitFor(() => expect(screen.queryByText("LEGACY-001")).not.toBeInTheDocument());
  });

  it("FE-051：共享日期区间传递到经营报表和订单利润", async () => {
    renderLight(<ReportsPage />, { user: "admin" });
    const setRange = async (report: "operating" | "commission" | "profit") => {
      const labels = {
        operating: "经营损益",
        commission: "分润对账",
        profit: "订单利润",
      } as const;
      await gotoTab(labels[report]);
      const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
      if (report === "operating") await ui.click(await within(pane).findByRole("button", { name: "筛选" }, { timeout: 10_000 }));
      await waitFor(() => expect(pane.querySelectorAll(".ant-picker-range input")).toHaveLength(2), { timeout: 10_000 });
      await setAntdDateRange(pane, ui, "2026-10-01", "2026-10-31");
    };

    await setRange("operating");
    await waitFor(() => expect(vi.mocked(reportsApi.monthlyPnl)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31" }));
    await gotoTab("业务分析");
    await waitFor(() => expect(vi.mocked(reportsApi.businessPnl)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31" }));
    await setRange("commission");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31", all_people: true, limit: 10, offset: 0, sort_desc: true }));
    await setRange("profit");
    await waitFor(() => expect(vi.mocked(reportsApi.orderProfit)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31", limit: 10, offset: 0, sort_desc: true }));
  });

  it("FE-053：页内导出成功后创建下载锚点并显示结果反馈", async () => {
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const successSpy = vi.spyOn(appMessage, "success").mockImplementation((() => undefined) as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("经营损益");
    const monthlyPanel = screen.getByRole("tabpanel", { name: "经营损益" });
    const filters = within(monthlyPanel).getByRole("button", { name: "筛选" });
    await ui.click(filters);
    await setAntdDateRange(monthlyPanel, ui, "2026-10-01", "2026-10-31");
    await ui.click(filters);
    await ui.click(within(monthlyPanel).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledWith("monthly-pnl", { from: "2026-10-01", to: "2026-10-31", sort_desc: true }));
    expect(createUrl).toHaveBeenCalled();
    expect(revokeUrl).toHaveBeenCalled();
    expect(successSpy).toHaveBeenCalledWith("报表已导出");
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });

  it("报表导出失败显示错误，按钮恢复后可重试成功", async () => {
    let rejectExport!: (error: Error) => void;
    vi.mocked(reportsApi.exportCsv).mockImplementationOnce(() => new Promise((_, reject) => { rejectExport = reject; }));
    const errorSpy = vi.spyOn(appMessage, "error").mockImplementation((() => undefined) as never);
    const successSpy = vi.spyOn(appMessage, "success").mockImplementation((() => undefined) as never);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("经营损益");
    const monthlyPanel = screen.getByText("月度经营损益").closest("[role=tabpanel]") as HTMLElement;
    const button = within(monthlyPanel).getByRole("button", { name: "导出" });

    await ui.click(button);
    expect(button).toHaveClass("ant-btn-loading");
    await act(async () => { rejectExport(new Error("导出暂时不可用")); });
    expect(errorSpy).toHaveBeenCalledWith("导出暂时不可用");
    expect(button).not.toHaveClass("ant-btn-loading");
    expect(button).toBeEnabled();

    await ui.click(button);
    await waitFor(() => expect(successSpy).toHaveBeenCalledWith("报表已导出"));
    expect(vi.mocked(reportsApi.exportCsv)).toHaveBeenCalledTimes(2);
    expect(button).not.toHaveClass("ant-btn-loading");
  });

  it("统计周期在月度损益和业务分析之间保持一致", async () => {
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("经营损益");
    await screen.findAllByText("订单收入"); // MonthlyPnl StatRow + 列标题一定渲染
    const pane = screen.getByRole("tabpanel", { name: "经营损益" });
    await ui.click(within(pane).getByRole("button", { name: "筛选" }));
    await setAntdDateRange(pane, ui, "2026-01-01", "2026-01-31");
    // 区间变化 → monthlyPnl 重新请求（deps 含 params.from）
    await waitFor(() =>
      expect(vi.mocked(reportsApi.monthlyPnl)).toHaveBeenCalledWith({ from: "2026-01-01", to: "2026-01-31" }),
    );
    await gotoTab("业务分析");
    await waitFor(() =>
      expect(vi.mocked(reportsApi.businessPnl)).toHaveBeenCalledWith({ from: "2026-01-01", to: "2026-01-31" }),
    );
  });

  it("FE-270：月度损益和业务损益历史空区间清空旧明细", async () => {
    vi.mocked(reportsApi.monthlyPnl).mockImplementation((params) => Promise.resolve(
      params?.from === "2026-10-01" && params?.to === "2026-10-31"
        ? reportResponse([], { sales_income: "0", operating_profit: "0" })
        : reportResponse(
            [{ month: "2026-11", sales_income: "100", cost: "50", operating_expense: "0", rebate_income: "0", operating_profit: "50" }],
            { sales_income: "100", operating_profit: "50" },
          ),
    ) as never);
    vi.mocked(reportsApi.businessPnl).mockImplementation((params) => Promise.resolve(
      params?.from === "2026-10-01" && params?.to === "2026-10-31"
        ? reportResponse([], { main_profit: "0" })
        : reportResponse(
            [{ order_type: "HS", business_mode: "SELF", main_income: "100", cost: "50", main_profit: "50" }],
            { main_profit: "50" },
          ),
    ) as never);
    renderLight(<ReportsPage />, { user: "admin" });

    await gotoTab("经营损益");
    await screen.findByText("2026-11");
    const pane = screen.getByRole("tabpanel", { name: "经营损益" });
    await ui.click(within(pane).getByRole("button", { name: "筛选" }));
    await setAntdDateRange(pane, ui, "2026-10-01", "2026-10-31");
    await waitFor(() => expect(vi.mocked(reportsApi.monthlyPnl)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31" }));
    await waitFor(() => expect(screen.queryByText("2026-11")).not.toBeInTheDocument());
    await gotoTab("业务分析");
    await waitFor(() => expect(vi.mocked(reportsApi.businessPnl)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31" }));
  });

  it("FE-272：订单利润历史空区间清空收入成本和净利明细", async () => {
    vi.mocked(reportsApi.orderProfit).mockImplementation((params) => Promise.resolve(
      params?.from === "2026-10-01" && params?.to === "2026-10-31"
        ? reportResponse([], { income: "0", cost: "0", rebate: "0", net_profit: "0" })
        : reportResponse(
            [{ order_no: "HS-FE272", order_type: "HS", trade_date: "2026-11-01", status: "DONE", income: "100", cost: "60", rebate: "0", net_profit: "40" }],
            { income: "100", cost: "60", rebate: "0", net_profit: "40" },
          ),
    ) as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("订单利润");
    await screen.findByText("HS-FE272");
    const pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2026-10-01", "2026-10-31");
    await waitFor(() => expect(vi.mocked(reportsApi.orderProfit)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31", limit: 10, offset: 0, sort_desc: true }));
    await waitFor(() => expect(screen.queryByText("HS-FE272")).not.toBeInTheDocument());
  });

  it("FE-273：分润对账日期筛选切换到历史空态", async () => {
    vi.mocked(reportsApi.commission).mockImplementation((params) => Promise.resolve(
      params?.from === "2026-10-01" && params?.to === "2026-10-31"
        ? commissionResponse([], { order_count: 0, profit_base: "0" })
        : commissionResponse(
            [{ order_id: 273, order_no: "HS-FE273", profit_base: "10", orders: [{ user_id: 1, order_id: 273, order_no: "HS-FE273", profit_base: "10", rate: "0.1" }] }],
            { order_count: 1, profit_base: "10" },
          ),
    ) as never);
    renderLight(<ReportsPage />, { user: "admin" });

    await gotoTab("分润对账");
    await screen.findByText("HS-FE273");
    let pane = document.querySelector(".ant-tabs-tabpane-active") as HTMLElement;
    await setAntdDateRange(pane, ui, "2026-10-01", "2026-10-31");
    await waitFor(() => expect(vi.mocked(reportsApi.commission)).toHaveBeenLastCalledWith({ from: "2026-10-01", to: "2026-10-31", all_people: true, limit: 10, offset: 0, sort_desc: true }));
    await waitFor(() => expect(screen.queryByText("HS-FE273")).not.toBeInTheDocument());

  });

  it("分润对账加载失败显示错误条，点「重新加载」可重试成功", async () => {
    vi.mocked(reportsApi.commission).mockRejectedValueOnce({ isAxiosError: true, message: "Network Error" } as unknown as never);
    renderLight(<ReportsPage />, { user: "admin" });
    await gotoTab("分润对账");
    await waitFor(() => expect(document.querySelector(".ui-error-banner")).toBeTruthy());
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    await screen.findAllByText("分润合计"); // 重试成功后渲染 Commission StatRow + table header
  });
});
