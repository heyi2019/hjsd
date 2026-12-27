import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import dayjs from "dayjs";
import { optionSetsApi } from "@/shared/api/options.api";
import { renderLight, renderLightWithPeriod } from "@fixtures/shared/render";
import { currentReportPeriod, previousReportPeriod } from "@/shared/lib/reportPeriod";
import type { PeriodState } from "@/shared/state/businessPeriod";

function state(ready = true): PeriodState {
  return { period: { from: "2026-11-16", to: "2026-12-15" }, startDay: 16, ready, error: null,
    retry: vi.fn(), setPeriod: vi.fn(), useCurrentPeriod: vi.fn(), usePreviousPeriod: vi.fn(), useAllPeriods: vi.fn() };
}

describe("日期快捷筛选", () => {
  it("H5 单月区间跨年保留起点，取消不提交，点结束日自动应用", async ({ onTestFinished }) => {
    const media = window.matchMedia("");
    const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("max-width: 640px") }));
    onTestFinished(() => spy.mockRestore());
    const user = userEvent.setup();
    const config = state();
    renderLight(<BusinessPeriodPicker state={config} />);
    const open = () => user.click(screen.getByPlaceholderText("开始日期"));
    await open();
    await user.click(await screen.findByLabelText("2026-11-29"));
    await user.click(screen.getByText("取消"));
    await open();
    await user.click(await screen.findByLabelText("下个月"));
    await user.click(screen.getByLabelText("2026-12-31"));
    await user.click(screen.getByLabelText("下个月"));
    expect(screen.getByText("2026-12-31")).toBeVisible();
    expect(screen.queryByLabelText("2026-12-31")).toBeNull();
    expect(config.setPeriod).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText("2027-01-02"));
    expect(config.setPeriod).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-31", to: "2027-01-02" });
    expect(screen.queryByText("选择结束日期")).toBeNull();
    await open();
    await user.dblClick(await screen.findByLabelText("2026-11-16"));
    expect(config.setPeriod).toHaveBeenLastCalledWith({ from: "2026-11-16", to: "2026-11-16" });
  });

  it("日期配置未就绪时禁用快捷操作", () => {
    render(<BusinessPeriodPicker state={state(false)} />);
    expect(screen.getByRole("button", { name: "本期" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上期" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部" })).toBeDisabled();
  });
  it("按后台起始日高亮本期与上期，自定义日期不误选快捷项", async () => {
    const config = { ...state(), startDay: 28 };
    const view = (period: PeriodState["period"]) => <BusinessPeriodPicker state={{ ...config, period }} />;
    const { rerender } = render(view(currentReportPeriod(undefined, 28)));
    expect(screen.getByRole("button", { name: "本期", pressed: true })).toBeVisible();
    rerender(view(previousReportPeriod(undefined, 28)));
    expect(screen.getByRole("button", { name: "上期", pressed: true })).toBeVisible();
    rerender(view({ from: "2026-01-02", to: "2026-01-03" }));
    expect(screen.queryByRole("button", { pressed: true })).toBeNull();
    rerender(view(null));
    expect(screen.getByRole("button", { name: "全部", pressed: true })).toBeVisible();
    const user = userEvent.setup();
    screen.getByRole("button", { name: "本期" }).focus();
    await user.keyboard("{Enter}");
    screen.getByRole("button", { name: "上期" }).focus();
    await user.keyboard(" ");
    screen.getByRole("button", { name: "全部" }).focus();
    await user.keyboard("{Enter}");
    expect(config.useCurrentPeriod).toHaveBeenCalledOnce();
    expect(config.usePreviousPeriod).toHaveBeenCalledOnce();
    expect(config.useAllPeriods).toHaveBeenCalledOnce();
  });

  it("独立列表按配置切换日期并可清空，不修改其他列表的日期", async () => {
    const get = vi.spyOn(optionSetsApi, "get").mockResolvedValue({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "27" }] } as never);
    try {
      const change = vi.fn();
      const other = vi.fn();
      const user = userEvent.setup();
      renderLightWithPeriod(<>
        <BusinessPeriodPicker label="库存日期" value={null} onChange={change} />
        <BusinessPeriodPicker label="审计日期" value={null} onChange={other} />
      </>);
      await user.click(screen.getAllByRole("button", { name: "本期" })[0]);
      await user.click(screen.getAllByRole("button", { name: "上期" })[0]);
      await user.click(screen.getAllByRole("button", { name: "全部" })[0]);
      const dates = (period: PeriodState["period"]) => period && [dayjs(period.from), dayjs(period.to)];
      expect(change.mock.calls).toEqual([[dates(currentReportPeriod(undefined, 27))], [dates(previousReportPeriod(undefined, 27))], [null]]);
      expect(other).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });
});
