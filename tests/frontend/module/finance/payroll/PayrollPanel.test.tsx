import { payrollSummary } from "./payrollFixtures";
import { HashRouter } from "react-router-dom";
import { connectionRestored } from "@/shared/reload/recoveryPolicy";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { FinancePage } from "@/finance/FinancePage";
import { PayrollPanel } from "@/finance/payroll/PayrollPanel";
import { payrollApi, type PayrollRow } from "@/shared/api/payroll.api";
import { employeesApi } from "@/shared/api/org.api";
import { renderLight as renderPanel } from "@fixtures/shared/render";
import * as sessionState from "@/shared/state/session";

describe("工资发放权限", () => {
  it("仅有工资查看权限的角色可看到工资页签", async () => {
    let view!: ReturnType<typeof renderLight>;
    await act(async () => { view = renderLight(<FinancePage />, { user: "admin" }); });
    expect(screen.getByRole("tab", { name: "工资发放" })).toBeInTheDocument();
    view.unmount();
    await act(async () => { renderLight(<FinancePage />, { user: "viewer" }); });
    expect(screen.queryByRole("tab", { name: "工资发放" })).not.toBeInTheDocument();
  });
});

describe("工资发放", () => {
  beforeEach(() => {
    vi.mocked(payrollApi.period).mockResolvedValue({ start: "2026-10-16", end: "2026-11-15" });
  });

  it("直达工资页先按服务端上期取数，面板只接手一次，刷新重新查询", async () => {
    const { preparePayrollEntry } = await import("@/finance/payroll/payrollEntry");
    const original = window.location.href;
    const state = window.history.state;
    window.history.replaceState(null, "", "#/funds?tab=payroll");
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16",
      period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    const clear = preparePayrollEntry();
    try {
      await waitFor(() => expect(payrollApi.month).toHaveBeenCalledTimes(1));
      const { usePayrollPeriod } = await import("@/finance/payroll/usePayrollPeriod");
      const { result } = renderHook(() => usePayrollPeriod());
      await waitFor(() => expect(result.current.salary?.month).toBe("2026-10-16"));
      expect(payrollApi.period).toHaveBeenCalledTimes(1);
      expect(payrollApi.month).toHaveBeenCalledTimes(1);
      expect(payrollApi.projects).toHaveBeenCalledTimes(1);
      await act(async () => { await result.current.reload(); });
      expect(payrollApi.month).toHaveBeenCalledTimes(2);
    } finally {
      clear?.();
      window.history.replaceState(state, "", original);
    }
  });

  it("首次进入工资页接手上期摘要和项目，刷新不复用合并结果", async () => {
    const { preparePayrollEntry } = await import("@/finance/payroll/payrollEntry");
    const { usePayrollPeriod } = await import("@/finance/payroll/usePayrollPeriod");
    const original = window.location.href;
    const state = window.history.state;
    const salary = { month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
      summary: payrollSummary(), items: [], unidentified_pending_orders: [] };
    vi.mocked(payrollApi.period).mockResolvedValueOnce({ start: salary.month, end: salary.period_end, salary, projects: [] });
    vi.mocked(payrollApi.month).mockResolvedValue(salary);
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    window.history.replaceState(null, "", "#/funds?tab=payroll");
    const clear = preparePayrollEntry();
    try {
      const { result } = renderHook(() => usePayrollPeriod());
      await waitFor(() => expect(result.current.salary).toEqual(salary));
      expect(payrollApi.period).toHaveBeenCalledWith(undefined, true, expect.any(AbortSignal), true);
      expect(payrollApi.month).not.toHaveBeenCalled();
      expect(payrollApi.projects).not.toHaveBeenCalled();
      await act(async () => { await result.current.reload(); });
      expect(payrollApi.month).toHaveBeenCalledTimes(1);
      expect(payrollApi.projects).toHaveBeenCalledTimes(1);
    } finally {
      clear?.();
      window.history.replaceState(state, "", original);
    }
  });

  it("首次点工资页签只读一次月份，离开后旧响应不能发起工资查询", async () => {
    const original = window.location.href;
    const state = window.history.state;
    window.history.replaceState(null, "", "#/funds");
    let finish!: () => void;
    vi.mocked(payrollApi.period).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ start: "2026-10-16", end: "2026-11-15" });
    }));
    const view = renderLight(<HashRouter><FinancePage /></HashRouter>, { user: "admin" });
    try {
      expect(payrollApi.period).not.toHaveBeenCalled();
      const ui = userEvent.setup();
      await ui.click(await screen.findByRole("tab", { name: "工资发放" }));
      await waitFor(() => expect(payrollApi.period).toHaveBeenCalledTimes(1));
      const signal = vi.mocked(payrollApi.period).mock.calls[0][2];
      expect(signal?.aborted).toBe(false);
      await ui.click(screen.getByRole("tab", { name: "总览" }));
      await waitFor(() => expect(signal?.aborted).toBe(true));
      await act(async () => { finish(); });
      expect(payrollApi.month).not.toHaveBeenCalled();
      expect(payrollApi.projects).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      window.history.replaceState(state, "", original);
    }
  });

  it("仅查看本人工资时不补出其他员工，也不显示工资写操作", async ({ onTestFinished }) => {
    const useRealSession = sessionState.useSession;
    const session = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
      ...useRealSession(), can: code => code !== "payroll.read.all",
    }));
    onTestFinished(() => { session.mockRestore(); });
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 9, username: "other", display_name: "其他同事", is_active: true }]);
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    const row: PayrollRow = {
      user_id: 1, user_name: "本人明细", profit: "0", bonus: "0", deduction: "0", carry: "0", result: "0",
      gross: "0", payable: "0", next_carry: "0", paid: "0", remaining: "0", status: "DRAFT", locked_at: null,
      pending_orders: [], items: [], orders: [], payments: [],
    };
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16",
      period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("本人明细")).toBeVisible();
    expect(screen.queryByText("其他同事")).toBeNull();
    expect(screen.queryByRole("button", { name: /确认结算|奖金\/扣款|新增工资项目|发薪日设置/ })).toBeNull();
  });

  it("工资统计与发薪提醒使用后端当期结果，汇总损坏时阻止操作", async () => {
    const period = {
      month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
      summary: { ...payrollSummary(), payable: "237.51", paid: "30.00", remaining: "207.51", payday: 10, payment_due: true },
      items: [], unidentified_pending_orders: [],
    };
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ ...period, summary: { ...period.summary, paid: "异常" } })
      .mockResolvedValueOnce(period);
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资数据不完整，请重新加载")).toBeVisible();
    expect(screen.queryByText("工资数据不可用，请点击重试")).toBeNull();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText(/所选月份已到发薪日.*登记发放或确认结算/)).toBeVisible();
    for (const value of ["237.51", "30.00", "207.51"]) expect(screen.getByText(value)).toBeVisible();
  });

  it("工资数据响应不完整时显示错误并可重试", async () => {
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ items: null, unidentified_pending_orders: [] } as never)
      .mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady={false} pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资数据不完整，请重新加载")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重新加载工资" }));
    await waitFor(() => expect(screen.queryByText("工资数据不完整，请重新加载")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeEnabled();
  });

  it("工资断线后切换月份，重连只恢复新月份查询", async () => {
    const offline = Object.assign(new Error("网络中断"), { code: "ERR_NETWORK" });
    vi.mocked(payrollApi.month).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce({ month: "2026-11-16", period_start: "2026-11-16", period_end: "2026-12-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledOnce());
    vi.mocked(payrollApi.period).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce({ start: "2026-11-16", end: "2026-12-15" });
    await userEvent.click(screen.getByRole("button", { name: "本月" }));
    await act(async () => { window.dispatchEvent(new Event(connectionRestored)); });
    await waitFor(() => expect(payrollApi.month).toHaveBeenLastCalledWith("2026-11-16", true, expect.any(AbortSignal)));
    expect(payrollApi.month).toHaveBeenCalledTimes(2);
    expect(payrollApi.period).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeEnabled();
  });

  it("工资读取失败后重新选择同一期会重新加载", async () => {
    vi.mocked(payrollApi.month).mockRejectedValueOnce(new Error("工资读取失败"))
      .mockRejectedValueOnce(new Error("工资再次读取失败"))
      .mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资读取失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "本月" }));
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("工资再次读取失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("工资再次读取失败")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeEnabled();
  });

  it("待处理订单含无效条目时提示错误并可重新加载", async () => {
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [null] } as never)
      .mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资数据不完整，请重新加载")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText("工资数据不完整，请重新加载")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeEnabled();
  });

  it("工资合计金额异常时不展示错误汇总或开放操作", async () => {
    const row = { user_id: 1, user_name: "异常员工", profit: "0", bonus: "0", deduction: "0", carry: "0",
      result: "0", gross: "0", payable: "-0.50", next_carry: "0", paid: "0", remaining: "0", status: "DRAFT", locked_at: null,
      pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资数据不完整，请重新加载")).toBeInTheDocument();
    expect(screen.queryByText("异常员工")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
  });

  it("工资月份不匹配时隐藏错误月份的工资，重试仍查询所选月份", async () => {
    const salary = { month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] };
    vi.mocked(payrollApi.month)
      .mockResolvedValueOnce({ ...salary, period_end: "2026-12-15" })
      .mockResolvedValueOnce(salary);
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "staff", display_name: "员工甲", is_active: true }]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("工资数据与所选月份不一致，请重新加载")).toBeVisible();
    expect(screen.queryByText("员工甲")).toBeNull();
    expect(screen.getByRole("button", { name: "登记奖金/扣款" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("员工甲")).toBeVisible();
    expect(payrollApi.month).toHaveBeenLastCalledWith("2026-10-16", true, expect.any(AbortSignal));
  });

  it("工资加载完成时保留正在输入的月份日期，回车后查询所选日期", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(payrollApi.month).mockImplementationOnce(async month => {
      await pending;
      return { month, period_start: month, period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] };
    });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    const input = await screen.findByDisplayValue("2026-10");
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.paste("2026-08");
    expect(input).toHaveValue("2026-08");
    await act(async () => { finish(); });
    expect(input).toHaveValue("2026-08");
    await userEvent.keyboard("{Enter}");
    expect(payrollApi.period).toHaveBeenLastCalledWith("2026-08-31", false, expect.any(AbortSignal));
  });

  it("切换月份时不保留上月可操作的工资行", async () => {
    const row = { user_id: 1, user_name: "上月员工", profit: "100", bonus: "0", deduction: "0", carry: "0",
      adjustment: "0", result: "100", gross: "100", payable: "100", next_carry: "0", paid: "0", remaining: "100",
      status: "DRAFT", locked_at: null, pending_orders: [], pending_adjustments: [], items: [], orders: [], adjustments: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.period).mockResolvedValueOnce({ start: "2026-10-16", end: "2026-11-15" })
      .mockResolvedValueOnce({ start: "2026-11-16", end: "2026-12-15" });
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(payrollApi.month).mockResolvedValueOnce({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] })
      .mockImplementationOnce(async () => {
        await pending;
        return { month: "2026-11-16", period_start: "2026-11-16", period_end: "2026-12-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] };
      });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "staff", display_name: "在职员工", is_active: true }]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("上月员工")).toBeInTheDocument();
    expect(screen.queryByText("往期工资调整")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "往期调整" })).not.toBeInTheDocument();
    vi.mocked(payrollApi.period).mockImplementation(async () => ({ start: "2026-11-16", end: "2026-12-15" }));
    await userEvent.click(screen.getByRole("button", { name: "下月" }));
    expect(await screen.findByText("2026-11-16 至 2026-12-15")).toBeInTheDocument();
    expect(screen.queryByText("上月员工")).not.toBeInTheDocument();
    expect(screen.queryByText("在职员工")).not.toBeInTheDocument();
    await act(async () => { finish(); });
    expect(await screen.findByText("在职员工")).toBeVisible();
  });
  it("无法确定分润人员的订单提供直达处理入口", async () => {
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [],
      unidentified_pending_orders: [{ order_id: 42, order_no: "HS0042", reason: "未配置" }] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("2026-10-16 至 2026-11-15")).toBeInTheDocument();
    expect(payrollApi.month).toHaveBeenCalledWith("2026-10-16", true, expect.any(AbortSignal));
    await userEvent.click(await screen.findByText("查看 1 笔待处理订单"));
    expect(await screen.findByRole("link", { name: /HS0042/ })).toHaveAttribute("href", "#/business/ledger?allocation_order_id=42");
  });
});
