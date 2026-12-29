// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePayrollPeriod } from "@/finance/payroll/usePayrollPeriod";
import { payrollApi, type PayrollMonth } from "@/shared/api/payroll.api";

vi.mock("@/shared/api/payroll.api");

const first = { start: "2026-10-16", end: "2026-11-15" };
const next = { start: "2026-11-16", end: "2026-12-15" };

function salary(period: typeof first): PayrollMonth {
  return {
    month: period.start, period_start: period.start, period_end: period.end,
    summary: { payable: "0", paid: "0", remaining: "0", payday: null, is_historical: false, payment_due: false },
    items: [], unidentified_pending_orders: [],
  };
}

describe("工资期次查询", () => {
  beforeEach(() => {
    vi.mocked(payrollApi.period).mockResolvedValue(first);
    vi.mocked(payrollApi.month).mockResolvedValue(salary(first));
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
  });

  it("隐藏工资页取消读取，切回保留预览并重新核对期次和工资", async () => {
    const { result, rerender } = renderHook(active => usePayrollPeriod(active), { initialProps: true });
    await waitFor(() => expect(result.current.salary?.month).toBe(first.start));
    let finish!: (value: PayrollMonth) => void;
    vi.mocked(payrollApi.month).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    act(() => { void result.current.reload(); });
    const signal = vi.mocked(payrollApi.month).mock.lastCall?.[2];
    rerender(false);
    expect(signal?.aborted).toBe(true);
    await act(async () => { finish(salary(next)); });
    expect(result.current.salary?.month).toBe(first.start);
    rerender(true);
    expect(result.current.periodChanging).toBe(true);
    expect(result.current.salary?.month).toBe(first.start);
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledTimes(3));
    expect(payrollApi.period).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(false);
  });

  it("连续选择同一工资期次只查询一次，切换目标后取消旧查询且迟到响应不能覆盖新期", async () => {
    const { result } = renderHook(usePayrollPeriod);
    await waitFor(() => expect(result.current.salary?.month).toBe(first.start));
    let finish!: (value: typeof first) => void;
    const slow = new Promise<typeof first>(resolve => { finish = resolve; });
    vi.mocked(payrollApi.period).mockReturnValue(slow);
    act(() => {
      void result.current.selectPeriod(next.start);
      void result.current.selectPeriod(next.start);
    });
    expect(payrollApi.period).toHaveBeenCalledTimes(2);
    const pending = vi.mocked(payrollApi.period).mock.lastCall?.[2];
    vi.mocked(payrollApi.period).mockResolvedValue(first);
    await act(async () => { await result.current.selectPeriod(); });
    expect(pending?.aborted).toBe(true);
    await act(async () => { finish(next); });
    expect(result.current.salary?.month).toBe(first.start);
    expect(payrollApi.month).toHaveBeenCalledOnce();
  });

  it("工资期初相同但期末调整时取消旧工资与项目请求，只补读一次", async () => {
    const adjusted = { ...first, end: "2026-11-14" };
    let finish!: (value: PayrollMonth) => void;
    vi.mocked(payrollApi.month).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(usePayrollPeriod);
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledOnce());
    const oldSalary = vi.mocked(payrollApi.month).mock.lastCall?.[2];
    const oldProjects = vi.mocked(payrollApi.projects).mock.lastCall?.[0];
    vi.mocked(payrollApi.period).mockResolvedValue(adjusted);
    vi.mocked(payrollApi.month).mockResolvedValue(salary(adjusted));
    await act(async () => { await result.current.selectPeriod(first.start); });
    await waitFor(() => expect(result.current.salary?.period_end).toBe(adjusted.end));
    expect(payrollApi.month).toHaveBeenCalledTimes(2);
    expect(payrollApi.projects).toHaveBeenCalledTimes(2);
    expect(oldSalary?.aborted).toBe(true);
    expect(oldProjects?.aborted).toBe(true);
    await act(async () => { finish(salary(first)); });
    expect(result.current.salary?.period_end).toBe(adjusted.end);
    expect(result.current.error).toBeNull();
  });

  it("工资项目刷新失败时清空旧项目与工资，重试后一起恢复", async () => {
    const project = { id: 1, name: "出勤奖", kind: "BONUS" as const, active: true };
    vi.mocked(payrollApi.projects).mockResolvedValueOnce([project])
      .mockRejectedValueOnce(new Error("读取工资项目失败"))
      .mockResolvedValue([{ ...project, active: false }]);
    const { result } = renderHook(usePayrollPeriod);
    await waitFor(() => expect(result.current.projects).toEqual([project]));
    await act(async () => { await result.current.reload(); });
    expect(result.current.error).not.toBeNull();
    expect(result.current.salary).toBeNull();
    expect(result.current.projects).toEqual([]);
    await act(async () => { await result.current.retry(); });
    expect(result.current.projects).toEqual([{ ...project, active: false }]);
    expect(result.current.salary?.month).toBe(first.start);
  });

  it("工资期次日期无效时不查询工资或项目，重试仍按原选择读取", async () => {
    vi.mocked(payrollApi.period).mockResolvedValueOnce({ start: "2026-02-30", end: "2026-03-15" });
    const { result } = renderHook(usePayrollPeriod);
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(payrollApi.month).not.toHaveBeenCalled();
    expect(payrollApi.projects).not.toHaveBeenCalled();
    await act(async () => { await result.current.retry(); });
    await waitFor(() => expect(result.current.salary?.month).toBe(first.start));
    expect(vi.mocked(payrollApi.period).mock.lastCall?.slice(0, 2)).toEqual([undefined, true]);
    expect(result.current.error).toBeNull();
  });
});
