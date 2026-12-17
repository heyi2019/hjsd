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
  studio_cost: "30.00",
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
  it("不重复展示资金中心的余额、资金账户数量和资金账户明细", async () => {
    renderLight(<DataCenterPanel />, { user: "admin" });
    await screen.findByText("订单总数");
    expect(screen.queryByText("可用余额合计")).not.toBeInTheDocument();
    expect(screen.queryByText("资金账户数量")).not.toBeInTheDocument();
    expect(screen.queryByText("资金账户概览")).not.toBeInTheDocument();
  });

  it("展示三类成本、利润构成和利润合计", async () => {
    let resolveDataCenter: (value: typeof summary) => void = () => undefined;
    vi.mocked(reportsApi.dataCenter).mockReturnValue(new Promise((resolve) => { resolveDataCenter = resolve; }));
    renderLight(<DataCenterPanel />, { user: "admin" });
    expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenCalledTimes(1);
    await act(async () => { resolveDataCenter(summary); });
    expect(await screen.findByText("售出成本", { selector: ".ui-stat__label" })).toBeInTheDocument();
    expect(screen.getByText("售出成本").closest(".ui-stat")?.textContent).toContain("100.00");
    expect(screen.getByText("在途成本").closest(".ui-stat")?.textContent).toContain("70.00");
    expect(screen.getByText("押金占用").closest(".ui-stat")?.textContent).toContain("50.00");
    expect(screen.getByText("工作室成本").closest(".ui-stat")?.textContent).toContain("30.00");
    expect(screen.getByText("订单利润").closest(".ui-stat")?.textContent).toContain("60.00");
    expect(screen.getByText("工作室其他收入").closest(".ui-stat")?.textContent).toContain("20.00");
    expect(screen.getByText("经营利润").closest(".ui-stat")?.textContent).toContain("50.00");
    expect(screen.getByText("净利润").closest(".ui-stat")?.textContent).toContain("80.00");
    const waterfall = screen.getByRole("region", { name: "利润构成" });
    expect(waterfall).toHaveTextContent("工作室其他收入 +20.00 元");
    expect(waterfall).toHaveTextContent("工作室成本 −30.00 元");
    expect(waterfall.querySelectorAll("rect")).toHaveLength(4);
    expect(screen.getByRole("region", { name: "期间订单" })).toHaveTextContent("进行中订单1 单50.0%");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.hover(screen.getByRole("button", { name: "利润构成说明" }));
    expect(await screen.findByText(/订单利润 \+ 工作室其他收入 − 工作室成本 = 经营利润/)).toBeVisible();
    expect(screen.getByText(/净利润包含符合条件的其他独立收支/)).toBeVisible();
    await ui.unhover(screen.getByRole("button", { name: "利润构成说明" }));
    await ui.hover(screen.getByRole("button", { name: "押金占用说明" }));
    expect(await screen.findByText(/在押余额单独统计，不计入在途成本/)).toBeVisible();
    const period = screen.getByRole("region", { name: "期间经营" });
    const position = screen.getByRole("region", { name: "库存与押金" });
    expect(within(period).getByText("净利润")).toBeInTheDocument();
    expect(within(period).getByText("核算收入").closest(".ui-stat")).toHaveTextContent("180.00");
    expect(within(period).getByText("核算支出").closest(".ui-stat")).toHaveTextContent("100.00");
    expect(within(position).getByText("在途成本")).toBeInTheDocument();
    await ui.unhover(screen.getByRole("button", { name: "押金占用说明" }));
    await ui.hover(within(position).getByRole("button", { name: "在途成本说明" }));
    expect(await screen.findByText("所选期间入库且当前在库的订单，按累计支出减收入计算，不含押金收支")).toBeVisible();
  });

  it("手机经营概况区分净利润和经营利润，仅保留按期间查看订单的入口", async () => {
    const media = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const ui = userEvent.setup();
    const onNavigate = vi.fn();
    const range = { params: { from: "2026-11-16", to: "2026-12-15" }, picker: null };
    renderLight(<DataCenterPanel range={range} onNavigate={onNavigate} />, { user: "admin" });

    const period = screen.getByRole("region", { name: "期间经营" });
    await waitFor(() => expect(period).toHaveTextContent(/净利润\s*80\.00/));
    expect(period).toHaveTextContent(/核算收入\s*180\.00/);
    expect(period).toHaveTextContent(/核算支出\s*100\.00/);
    const inventory = screen.getByRole("region", { name: "库存与押金" });
    expect(inventory).toHaveTextContent(/在途成本\s*70\.00/);
    expect(inventory).toHaveTextContent(/押金占用\s*50\.00/);
    const composition = screen.getByRole("region", { name: "利润构成" });
    expect(composition).toHaveTextContent(/售出成本\s*100\.00/);
    expect(composition).toHaveTextContent(/工作室成本\s*30\.00/);
    expect(composition).toHaveTextContent(/订单利润\s*60\.00/);
    expect(composition).toHaveTextContent(/工作室其他收入\s*20\.00/);
    expect(composition).toHaveTextContent(/利润\s*50\.00/);

    await ui.click(within(period).getByRole("button", { name: /订单总数.*2/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?trade_date_from=2026-11-16&trade_date_to=2026-12-15");
    await ui.click(within(period).getByRole("button", { name: /进行中.*1/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?trade_date_from=2026-11-16&trade_date_to=2026-12-15&status=IN_PROGRESS");
    expect(within(period).queryByRole("button", { name: /订单利润|经营损益|分润对账/ })).not.toBeInTheDocument();
  });

  it("日期范围只传给经营指标接口", async () => {
    const range = { params: { from: "2026-11-01", to: "2026-11-15" }, picker: null };
    renderLight(<DataCenterPanel range={range} />, { user: "admin" });
    await screen.findByText("订单总数");
    expect(vi.mocked(reportsApi.dataCenter)).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-11-15" });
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
    expect(await screen.findByText("售出成本", { selector: ".ui-stat__label" })).toBeInTheDocument();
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
    expect(total).toHaveTextContent("2");
    const activeCard = screen.getByText("进行中").closest(".ui-entry-card") as HTMLElement;
    expect(activeCard).toHaveTextContent("1");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(total);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?trade_date_from=2026-11-01&trade_date_to=2026-11-15");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(activeCard);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?trade_date_from=2026-11-01&trade_date_to=2026-11-15&status=IN_PROGRESS");
    view.rerender(<DataCenterPanel onNavigate={onNavigate} range={{ params: {}, picker: null }} />);
    await waitFor(() => expect(activeCard).toHaveTextContent("1"));
    await userEvent.setup({ pointerEventsCheck: 0 }).click(activeCard);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?status=IN_PROGRESS");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(total);
    expect(onNavigate).toHaveBeenLastCalledWith("business/ledger?filters=all");
  });
});
