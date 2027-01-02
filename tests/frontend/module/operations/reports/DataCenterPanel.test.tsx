import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { DataCenterPanel } from "@/operations/reports/DataCenterPanel";
import { ReportsActiveContext } from "@/operations/reports/shared";
import { reportsApi } from "@/shared/api/reports.api";
import { dataCenterSummary } from "@fixtures/shared/api/api-responses";

vi.mock("@/shared/api/reports.api");

const summary = dataCenterSummary({
  order_count: 2,
  active_order_count: 1,
  sold_cost: "100.00",
  in_transit_cost: "70.00",
  deposit_held: "50.00",
  operating_profit: "50.00", operating_expense: "30.00", studio_cost: "30.00",
  account_sale_profit: "60.00",
  studio_other_income: "20.00",
  profit: "50.00",
  net_profit: "80.00",
  recognized_income: "180.00",
  recognized_expense: "100.00",
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(reportsApi.dataCenter).mockResolvedValue(summary);
});

describe("DataCenterPanel：经营指标", () => {
  it("展示三类成本、经营利润构成和利润合计", async () => {
    let resolveDataCenter: (value: typeof summary) => void = () => undefined;
    vi.mocked(reportsApi.dataCenter).mockReturnValue(new Promise((resolve) => { resolveDataCenter = resolve; }));
    const { rerender } = renderLight(
      <ReportsActiveContext.Provider value={false}>
        <DataCenterPanel preparing />
      </ReportsActiveContext.Provider>,
      { user: "admin" },
    );
    const placeholder = screen.getByRole("status", { name: "正在加载数据" });
    expect(reportsApi.dataCenter).not.toHaveBeenCalled();
    rerender(
      <ReportsActiveContext.Provider value>
        <DataCenterPanel />
      </ReportsActiveContext.Provider>,
    );
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBe(placeholder);
    expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenCalledTimes(1);
    await act(async () => { resolveDataCenter(summary); });
    expect(placeholder).not.toBeInTheDocument();
    expect(await screen.findByText("售出成本")).toBeInTheDocument();
    expect(screen.getByText("售出成本").closest("button")?.textContent).toContain("100.00");
    expect(screen.getByText("在库成本").closest(".ui-stat")?.textContent).toContain("70.00");
    expect(screen.getByText("押金占用").closest(".ui-stat")?.textContent).toContain("50.00");
    expect(screen.getByText("工作室支出").closest(".ui-stat")?.textContent).toContain("30.00");
    expect(screen.getByText("订单利润").closest(".ui-stat")?.textContent).toContain("60.00");
    expect(screen.getByText("工作室收入").closest(".ui-stat")?.textContent).toContain("20.00");
    const period = screen.getByRole("region", { name: "期间经营" });
    expect(within(period.querySelector(":scope > .ui-stat-row") as HTMLElement).getByText("经营利润").closest(".ui-stat")).toHaveTextContent("50.00");
    expect(within(period).queryByText("净利润")).not.toBeInTheDocument();
    expect(screen.queryByText("可用余额合计")).not.toBeInTheDocument();
    expect(screen.queryByText("资金账户数量")).not.toBeInTheDocument();
    expect(screen.queryByText("资金账户概览")).not.toBeInTheDocument();
    const waterfall = screen.getByRole("region", { name: "经营利润构成" });
    expect(waterfall).toHaveTextContent("工作室收入 +20.00 元");
    expect(waterfall).toHaveTextContent("工作室支出 −30.00 元");
    expect(waterfall.querySelectorAll("rect > title")).toHaveLength(4);
    expect(screen.queryByRole("region", { name: "期间订单" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /订单总数.*2/ })).toBeVisible();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.hover(screen.getByRole("button", { name: "经营利润构成说明" }));
    expect(await screen.findByText(/经营利润 = 订单利润 − 工作室净收支/)).toBeVisible();
    expect(screen.getByText(/工作室净收支 = 工作室支出 − 工作室收入/)).toBeVisible();
    await ui.unhover(screen.getByRole("button", { name: "经营利润构成说明" }));
    await ui.hover(screen.getByRole("button", { name: "押金占用说明" }));
    expect(await screen.findByText(/截至今日的在押余额/)).toBeVisible();
    const position = screen.getByRole("region", { name: "库存与押金" });
    expect(within(period).getByText("核算收入").closest(".ui-stat")).toHaveTextContent("180.00");
    expect(within(period).getByText("核算支出").closest(".ui-stat")).toHaveTextContent("100.00");
    expect(within(position).getByText("在库成本")).toBeInTheDocument();
    await ui.unhover(screen.getByRole("button", { name: "押金占用说明" }));
    await ui.hover(within(position).getByRole("button", { name: "在库成本说明" }));
    expect(await screen.findByText("所选期间入库且当前在库的订单，按累计支出减收入计算，不含押金收支")).toBeVisible();
  });

  it("手机经营概况区分净利润和经营利润，仅保留按期间查看订单的入口", async () => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const ui = userEvent.setup();
    const onNavigate = vi.fn();
    const onOpenStock = vi.fn();
    const range = { params: { from: "2026-11-16", to: "2026-12-15" }, picker: null };
    renderLight(<DataCenterPanel range={range} onNavigate={onNavigate} onOpenStock={onOpenStock} />, { user: "admin" });

    const period = screen.getByRole("region", { name: "期间经营" });
    await waitFor(() => expect(period).toHaveTextContent(/经营利润\s*50\.00/));
    expect(period).toHaveTextContent(/核算收入\s*180\.00/);
    expect(period).toHaveTextContent(/核算支出\s*100\.00/);
    const inventory = screen.getByRole("region", { name: "库存与押金" });
    expect(inventory).toHaveTextContent(/在库成本\s*70\.00/);
    expect(inventory).toHaveTextContent(/押金占用\s*50\.00/);
    const composition = screen.getByRole("region", { name: "经营利润构成" });
    expect(composition).toHaveTextContent(/售出成本\s*100.00/);
    expect(screen.queryByRole("region", { name: "订单成本明细" })).toBeNull();
    expect(composition).toHaveTextContent(/工作室支出\s*30\.00/);
    expect(composition).toHaveTextContent(/订单利润\s*60\.00/);
    expect(composition).toHaveTextContent(/工作室收入\s*20\.00/);
    expect(composition).toHaveTextContent(/利润\s*50\.00/);

    for (const [name, field, rule] of [
      ["期间经营", "经营利润", "订单利润−工作室净收支"],
      ["在库成本", "计算方式", "累计支出−累计收入不含押金收支"],
      ["押金占用", "统计时点", "截至今天的在押余额"],
      ["售出成本", "成本口径", "订单利润已包含相应支出"],
    ]) {
      const trigger = screen.getByRole("button", { name: name + "说明" });
      await ui.click(trigger);
      const tip = await screen.findByRole("tooltip", { name: new RegExp(name) });
      expect(within(tip).getByText(name)).toBeVisible();
      expect(within(tip).getByText(field).nextElementSibling).toHaveTextContent(rule);
      expect(screen.queryByRole("dialog")).toBeNull();
      await ui.click(document.body);
      await waitFor(() => expect(trigger).not.toHaveClass("ant-tooltip-open"));
    }
    expect(onOpenStock).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();

    await ui.click(within(period).getByRole("button", { name: /订单总数.*2/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all&trade_date_from=2026-11-16&trade_date_to=2026-12-15");
    await ui.click(within(period).getByRole("button", { name: /进行中.*1/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all&trade_date_from=2026-11-16&trade_date_to=2026-12-15&status=IN_PROGRESS");
    expect(within(period).queryByRole("button", { name: /订单利润|经营损益|分润对账/ })).not.toBeInTheDocument();
  });

  it("隐藏期间不请求，重新激活后重新读取经营指标", async () => {
    const { rerender } = renderLight(
      <ReportsActiveContext.Provider value={false}>
        <DataCenterPanel />
      </ReportsActiveContext.Provider>,
      { user: "admin" },
    );

    expect(vi.mocked(reportsApi.dataCenter)).not.toHaveBeenCalled();

    rerender(
      <ReportsActiveContext.Provider value>
        <DataCenterPanel />
      </ReportsActiveContext.Provider>,
    );

    await waitFor(() => {
      expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText("售出成本")).toBeInTheDocument();
  });

  it("经营总览重新加载订单数量后恢复订单入口", async () => {
    vi.mocked(reportsApi.dataCenter).mockResolvedValueOnce({ ...summary, active_order_count: 3 });
    renderLight(<DataCenterPanel />, { user: "admin" });
    await screen.findByText("报表数据不完整，请重新加载");
    const total = screen.getByRole("button", { name: /订单总数/ });
    expect(total).toHaveAttribute("aria-disabled", "true");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(total).toHaveTextContent("2"));
    expect(total).not.toHaveAttribute("aria-disabled", "true");
  });

  it("订单接口失败时显示错误并禁用订单入口", async () => {
    vi.mocked(reportsApi.dataCenter).mockRejectedValueOnce({ isAxiosError: true, message: "Network Error" });
    const onNavigate = vi.fn();
    renderLight(<DataCenterPanel onNavigate={onNavigate} />, { user: "admin" });
    const totalCard = await screen.findByRole("button", { name: /订单总数/ });
    await waitFor(() => expect(document.querySelector(".ant-alert")).toBeTruthy());
    expect(totalCard).toHaveTextContent("不可用");
    expect(totalCard).toHaveAttribute("aria-disabled", "true");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(totalCard);
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe("DataCenterPanel：订单入口", () => {
  it("展示订单总数和进行中数量并支持跳转", async () => {
    const onNavigate = vi.fn();
    const range = { params: { from: "2026-11-01", to: "2026-11-15" }, picker: null };
    const view = renderLight(<DataCenterPanel onNavigate={onNavigate} range={range} />, { user: "admin" });
    const total = await screen.findByRole("button", { name: /订单总数/ });
    expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-11-15" });
    expect(total).toHaveTextContent("2");
    const activeCard = screen.getByText("进行中").closest(".ui-entry-card") as HTMLElement;
    expect(activeCard).toHaveTextContent("1");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(total);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all&trade_date_from=2026-11-01&trade_date_to=2026-11-15");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(activeCard);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all&trade_date_from=2026-11-01&trade_date_to=2026-11-15&status=IN_PROGRESS");
    view.rerender(<DataCenterPanel onNavigate={onNavigate} range={{ params: {}, picker: null }} />);
    await waitFor(() => expect(activeCard).toHaveTextContent("1"));
    await userEvent.setup({ pointerEventsCheck: 0 }).click(activeCard);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all&status=IN_PROGRESS");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(total);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?from_overview=1&filters=all");
  });
});
