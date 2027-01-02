import { ordersApi } from "@/shared/api/orders-api/orders";
import { resolveMock, resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { OrderProfit } from "@/operations/reports/profit/OrderProfitReport";
import { AnalysisReport } from "@/operations/reports/AnalysisReport";
import { Commission } from "@/operations/reports/commission/CommissionReport";
import { DailyPnl } from "@/operations/reports/daily/DailyPnlReport";
import { reportsApi } from "@/shared/api/reports.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { employeesApi } from "@/shared/api/org.api";

vi.mock("@/business/shared/order_detail/OrderDetail", () => ({
  OrderDetail: ({ onCashflowChanged }: { onCashflowChanged: () => void }) => <button onClick={onCashflowChanged}>完成资金明细修改</button>,
}));
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/misc.api", () => ({ gameTypesApi: { list: vi.fn(async () => []) } }));
vi.mock("@/shared/api/options.api");

beforeEach(() => {
  vi.mocked(employeesApi.list).mockResolvedValue([]);
});

describe("经营报表服务端分页", () => {
  it.each(["risk", "efficiency", "customer"] as const)("%s 修改原单后按原期间和页码重查分析", async dimension => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const period = { from: "2026-11-03", to: "2026-11-19" };
    const group = { key: "HS", name: "分组", count: 4, days: "7", profit: "-50" };
    resolveMockOnce(vi.mocked(reportsApi.analysis), { items: [group], total: 21 });
    resolveMockOnce(vi.mocked(reportsApi.analysis), { items: [group], total: 21 });
    if (dimension === "risk") resolveMockOnce(vi.mocked(reportsApi.analysis), { items: [], total: 20 });
    resolveMock(vi.mocked(reportsApi.analysis), { items: [{ ...group, count: 3, days: "6", profit: "-40" }], total: dimension === "risk" ? 20 : 21 });
    resolveMock(vi.mocked(reportsApi.analysisOrders), [{ id: 42, number: "HS0042", day: period.to }]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1 }, orders: [] } as never);
    const view = renderLight(<AnalysisReport dimension={dimension} range={{ params: period, picker: null }} />, { user: "admin" });
    await screen.findByText("分组");
    expect(gameTypesApi.list).not.toHaveBeenCalled();
    await ui.click(view.container.querySelector(".ant-pagination-next")!);
    await waitFor(() => expect(reportsApi.analysis).toHaveBeenCalledTimes(2));
    await ui.click(await screen.findByRole("button", { name: dimension === "efficiency" ? "7" : "4" }));
    await ui.click(await screen.findByRole("button", { name: "HS0042" }));
    await ui.click(await screen.findByRole("button", { name: "完成资金明细修改" }));
    await waitFor(() => expect(reportsApi.analysis).toHaveBeenCalledTimes(dimension === "risk" ? 4 : 3));
    expect(reportsApi.analysis).toHaveBeenNthCalledWith(3, dimension, { ...period, limit: 20, offset: 20 });
    expect(reportsApi.analysis).toHaveBeenLastCalledWith(dimension, { ...period, limit: 20, offset: dimension === "risk" ? 0 : 20 });
    expect(await screen.findByText("-40.00")).toBeInTheDocument();
  });

  it("人员排名翻到第二页仍使用全局名次和服务端总数", async () => {
    vi.mocked(reportsApi.analysis).mockImplementation(async (_dimension, { offset = 0, limit = 20 }) => ({
      items: Array.from({ length: Math.min(limit, 21 - offset) }, (_, i) => {
        const rank = offset + i + 1;
        return { key: String(rank), name: "第 " + rank + " 位员工", kind: null, count: 1, cost: "1.00", days: "0",
          overdue: null, income: "2.00", profit: "1.00", losses: null, average: "1.00", rate: null };
      }),
      total: 21, offset, limit,
    }));
    const view = renderLight(<AnalysisReport dimension="ranking" range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("第 1 位员工")).toBeVisible();
    expect(screen.queryByText("第 21 位员工")).toBeNull();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(view.container.querySelector(".ant-pagination-next")!);
    await waitFor(() => expect(reportsApi.analysis).toHaveBeenLastCalledWith("ranking", { limit: 20, offset: 20 }));
    const employee = await screen.findByText("第 21 位员工");
    expect(employee.closest("td")?.querySelector(".analysis-rank")).toHaveTextContent("21");
  });

  it("订单利润翻页和改变时序时请求对应数据，合计保持全范围", async () => {
    vi.mocked(reportsApi.orderProfit).mockImplementation(async (params) => ({
      count: 11,
      total: { income: "1100", cost: "550", rebate: "0", net_profit: "550" },
      items: [{ order_id: params?.offset === 10 ? 11 : 1, order_no: params?.offset === 10 ? "HS-PAGE2" : "HS-PAGE1", order_type: "HS", trade_date: "2026-10-04", sale_date: "2026-10-04", status: "ACTIVE", income: "100", cost: "50", rebate: "0", net_profit: "50", personnel_cost: "0", order_net_profit: "50", extra_values: {}, option_label_snapshot: null }],
    }));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const { container } = renderLight(<OrderProfit range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("HS-PAGE1")).toBeInTheDocument();
    expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ limit: 10, offset: 0, sort_desc: true });
    await ui.click(container.querySelector(".ant-pagination-next")!);
    expect(await screen.findByText("HS-PAGE2")).toBeInTheDocument();
    expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ limit: 10, offset: 10, sort_desc: true });
    expect(screen.getAllByText("550.00").length).toBeGreaterThan(0);
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await waitFor(() => expect(reportsApi.orderProfit).toHaveBeenLastCalledWith({ limit: 10, offset: 0, sort_desc: false }));
  });

  it("分润对账翻页只请求当前页，切换时序回到第一页", async () => {
    vi.mocked(reportsApi.commission).mockImplementation(async (params) => ({
      total: { order_count: 11, profit_base: "550" }, people: [],
      order_groups: [{ order_id: params?.offset === 10 ? 11 : 1, order_no: params?.offset === 10 ? "HS-COMM2" : "HS-COMM1", inventory_date: "2026-10-04", outbound_date: null, profit_base: "50", personnel_profit_base: "50", orders: [] }],
    }));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const { container, unmount } = renderLight(<Commission range={{ params: {}, picker: null }} />, { user: "admin" });
    expect(await screen.findByText("HS-COMM1")).toBeInTheDocument();
    expect(reportsApi.commission).toHaveBeenLastCalledWith({ all_people: true, limit: 10, offset: 0, sort_desc: true });
    await ui.click(container.querySelector(".ant-pagination-next")!);
    expect(await screen.findByText("HS-COMM2")).toBeInTheDocument();
    expect(reportsApi.commission).toHaveBeenLastCalledWith({ all_people: true, limit: 10, offset: 10, sort_desc: true });
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await waitFor(() => expect(reportsApi.commission).toHaveBeenLastCalledWith({ all_people: true, limit: 10, offset: 0, sort_desc: false }));
    unmount();
    const items = Array.from({ length: 12 }, (_, index) => ({
      date: `2026-11-${String(20 - index).padStart(2, "0")}`, order_count: 1, recognized_order_count: 1,
      inbound_order_count: 1, inbound_occupied: "0", outbound_order_count: 1, outbound_profit: "0", order_net_profit: "0", studio_net: "0", operating_profit: "0",
      recognized_income: "0", recognized_expense: "0", net_profit: "0",
    }));
    vi.mocked(reportsApi.dailyPnl).mockResolvedValue({ items });
    const range = { params: {}, picker: null };
    const { container: daily, rerender } = renderLight(<DailyPnl range={range} teamId={1} teamFilter={null} onSelectDay={() => undefined} />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "2026-11-20" })).toBeInTheDocument();
    await ui.click(daily.querySelector(".ant-pagination-next")!);
    expect(await screen.findByRole("button", { name: "2026-11-09" })).toBeInTheDocument();
    rerender(<DailyPnl range={range} teamId={2} teamFilter={null} onSelectDay={() => undefined} />);
    expect(await screen.findByRole("button", { name: "2026-11-20" })).toBeInTheDocument();
  });
});
