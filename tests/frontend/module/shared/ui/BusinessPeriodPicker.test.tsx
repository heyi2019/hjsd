import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import dayjs from "dayjs";
import { optionSetsApi } from "@/shared/api/options.api";
import { renderLightWithPeriod } from "@fixtures/shared/render";
import { currentReportPeriod, previousReportPeriod } from "@/shared/lib/reportPeriod";
import type { PeriodState } from "@/shared/state/businessPeriod";

function state(ready = true): PeriodState {
  return { period: { from: "2026-11-16", to: "2026-12-15" }, startDay: 16, ready, error: null,
    retry: vi.fn(), setPeriod: vi.fn(), useCurrentPeriod: vi.fn(), usePreviousPeriod: vi.fn(), useAllPeriods: vi.fn() };
}

describe("日期快捷筛选", () => {
  it("支持使用 Enter 和空格切换日期", async () => {
    const period = state();
    const user = userEvent.setup();
    render(<BusinessPeriodPicker state={period} />);
    screen.getByRole("button", { name: "本期" }).focus();
    await user.keyboard("{Enter}");
    screen.getByRole("button", { name: "上期" }).focus();
    await user.keyboard(" ");
    screen.getByRole("button", { name: "全部" }).focus();
    await user.keyboard("{Enter}");
    expect(period.useCurrentPeriod).toHaveBeenCalledOnce();
    expect(period.usePreviousPeriod).toHaveBeenCalledOnce();
    expect(period.useAllPeriods).toHaveBeenCalledOnce();
  });
  it("日期配置未就绪时禁用快捷操作", () => {
    render(<BusinessPeriodPicker state={state(false)} />);
    expect(screen.getByRole("button", { name: "本期" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上期" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部" })).toBeDisabled();
  });
  it("按后台起始日高亮本期与上期，自定义日期不误选快捷项", () => {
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
