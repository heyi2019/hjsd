vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { proofs: async (type: string, number: string) =>
    type === "cashflow" && number === "ZC001" ? [{ id: 81, file_name: "凭证.mp4" }] : [] },
}));

import dayjs from "dayjs";
import { PayrollBatchModal } from "@/finance/payroll/PayrollBatchModal";
import { HashRouter } from "react-router-dom";
import { connectionRestored } from "@/shared/reload/recoveryPolicy";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { FinancePage } from "@/finance/FinancePage";
import { PayrollPanel } from "@/finance/payroll/PayrollPanel";
import { payrollRowActions } from "@/finance/payroll/payrollRowActions";
import { payrollApi, type PayrollRow } from "@/shared/api/payroll.api";
import { employeesApi } from "@/shared/api/org.api";
import { renderLight as renderPanel } from "@fixtures/shared/render";
import * as sessionState from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/transfers.api");
vi.mock("@/shared/api/studioExpenses.api");
vi.mock("@/shared/api/payroll.api");
vi.mock("@/shared/api/orders-api/order-form-fields", () => ({
  orderFormFieldsApi: {
    list: async (scope: string) => scope === "FUNDPAYROLL" ? [{
      id: 901, order_type_code: scope, field_key: "proof_images", label: "发放凭证",
      field_type: "TEXT", is_custom: false, is_active: true, required: false, section: "FINANCE",
    }] : [],
    listSectionLabels: async () => ({}),
  },
}));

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

function payrollSummary(row?: PayrollRow) {
  return {
    payable: row?.payable ?? "0.00", paid: row?.paid ?? "0.00", remaining: row?.remaining ?? "0.00",
    payday: null, payment_due: false, is_historical: false,
  };
}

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

  describe("手机工资", () => {
    beforeEach(() => {
      const media = window.matchMedia("");
      vi.mocked(window.matchMedia).mockImplementation(query => ({
        ...media, media: query, matches: query.includes("(max-width: 640px)"),
      }));
      vi.mocked(payrollApi.projects).mockResolvedValue([]);
      vi.mocked(employeesApi.list).mockResolvedValue([]);
    });

    it("手机首次进入工资发放时等月份和工资就绪再一起显示汇总与明细", async () => {
      let resolvePeriod!: () => void;
      let resolveSalary!: () => void;
      let resolveEmployees!: () => void;
      vi.mocked(employeesApi.list).mockImplementationOnce(() => new Promise(resolve => {
        resolveEmployees = () => resolve([]);
      }));
      vi.mocked(payrollApi.period).mockImplementationOnce(() => new Promise(resolve => {
        resolvePeriod = () => resolve({ start: "2026-10-16", end: "2026-11-15" });
      }));
      vi.mocked(payrollApi.month).mockImplementationOnce(month => new Promise(resolve => {
        resolveSalary = () => resolve({ month, period_start: month, period_end: "2026-11-15",
          summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
      }));
      renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
      const expectLoading = () => {
        expect(screen.queryByText("暂无数据")).toBeNull();
        expect(screen.queryByRole("heading", { name: "工资明细" })).toBeNull();
        expect(screen.queryByRole("button", { name: "发薪日设置" })).toBeNull();
        expect(screen.getByRole("status", { name: "正在加载工资" })).toBeVisible();
      };
      expectLoading();
      await act(async () => { resolvePeriod(); });
      expectLoading();
      await act(async () => { resolveSalary(); });
      expectLoading();
      await act(async () => { resolveEmployees(); });
      expect(screen.getByRole("heading", { name: "工资明细" })).toBeVisible();
      expect(screen.getByRole("button", { name: /待发/ })).toBeVisible();
      expect(screen.getByText("暂无数据")).toBeVisible();
    });

    it("手机切回工资发放刷新同一期时保留汇总和员工，刷新完成后恢复操作", async () => {
      const data = { month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
        summary: payrollSummary(), items: [], unidentified_pending_orders: [] };
      let finish!: () => void;
      vi.mocked(payrollApi.month).mockResolvedValueOnce(data).mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ ...data, summary: { ...data.summary, payable: "80", remaining: "80" } });
      }));
      vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "staff", display_name: "员工甲", is_active: true }]);
      const panel = (active: boolean) => <PayrollPanel active={active} fundsReady pools={[]} reloadFunds={async () => {}} />;
      const view = renderPanel(panel(true), { user: "admin" });
      await screen.findByText("员工甲");
      const totals = screen.getByRole("button", { name: /待发/ });
      view.rerender(panel(false));
      view.rerender(panel(true));
      await screen.findByRole("status", { name: "正在更新数据" });
      expect(totals).toBeVisible();
      expect(screen.queryByRole("button", { name: /待发/ })).toBeNull();
      expect(screen.getByText("1 人")).toBeVisible();
      expect(screen.getByText("员工甲")).toBeVisible();
      expect(screen.getByRole("button", { name: "发薪日设置" })).toBeDisabled();
      await act(async () => { finish(); });
      expect(screen.getByRole("button", { name: /待发/ })).toHaveTextContent("¥80.00");
      expect(screen.getByRole("button", { name: "发薪日设置" })).toBeEnabled();
    });

    it("手机工资读取失败只提示重试，恢复后未登记员工只显示一条明细空态", async () => {
      vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "staff", display_name: "员工甲", is_active: true }]);
      vi.mocked(payrollApi.month).mockRejectedValueOnce(new Error("工资读取失败")).mockResolvedValue({
        month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
        summary: payrollSummary(), items: [], unidentified_pending_orders: [],
      });
      renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
      expect(await screen.findByText("工资读取失败")).toBeVisible();
      expect(screen.queryByText("暂无数据")).toBeNull();
      expect(screen.queryByRole("heading", { name: "工资项目" })).toBeNull();
      expect(screen.getByRole("heading", { name: "工资明细", level: 2 })).toBeVisible();
      expect(screen.getByRole("button", { name: "工资明细说明" })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(await screen.findByText("未登记")).toBeVisible();
      expect(screen.queryByText("工资读取失败")).toBeNull();
      expect(screen.queryByRole("heading", { name: "工资项目" })).toBeNull();
      expect(screen.getByRole("button", { name: "新增工资项目" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "展开详情" }));
      expect(screen.getByText("本月暂无工资明细")).toBeVisible();
      expect(screen.queryByRole("button", { name: "确认结算" })).toBeNull();
      expect(screen.queryByRole("heading", { name: /订单分润|奖金和扣款|发放记录/ })).toBeNull();
    });

    it("手机工资默认上一业务期，筛选切换月份，锁定后可从展开区继续登记余款", async () => {
      const row: PayrollRow = {
        user_id: 1, user_name: "员工甲", profit: "120", bonus: "0", deduction: "0", carry: "0",
        gross: "120", result: "120", payable: "120", next_carry: "0", paid: "30", remaining: "90",
        status: "PARTIAL", locked_at: "2026-11-16 09:00", orders: [], payments: [], pending_orders: [], items: [],
      };
      vi.mocked(payrollApi.month).mockImplementation(async month => ({
        month, period_start: month, period_end: month === "2026-10-16" ? "2026-11-15" : "2026-12-15",
        summary: { ...payrollSummary(row), payment_due: true }, items: [row], unidentified_pending_orders: [],
      }));
      renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
      expect(await screen.findByText("部分发放")).toBeVisible();
      const totals = screen.getByText("待发", { selector: ".payroll-totals .ui-stat__label" }).closest(".payroll-totals");
      expect(totals).toHaveTextContent("已到发薪日");
      expect(totals).toHaveTextContent(/待发\s*¥90\.00/);
      expect(totals).toHaveTextContent(/应发\s*¥120\.00/);
      expect(totals).toHaveTextContent(/已发\s*¥30\.00/);
      expect(payrollApi.period).toHaveBeenLastCalledWith(undefined, true, expect.any(AbortSignal));
      expect(screen.getByText("2026-10-16 至 2026-11-15")).toBeVisible();
      expect(screen.queryByRole("button", { name: "下月" })).toBeNull();
      expect(screen.queryByRole("button", { name: "登记发放" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "展开详情" }));
      expect(screen.getByRole("button", { name: "登记发放" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "奖金/扣款" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "登记发放" }));
      const dialog = within(await screen.findByRole("dialog", { name: "登记工资发放" }));
      expect(dialog.getByText("2026-10-16 至 2026-11-15")).toBeVisible();
      expect(dialog.getByText("90.00")).toBeVisible();
      expect(dialog.getByText("仅登记发放，不自动转账")).toBeVisible();
      await userEvent.click(dialog.getByRole("button", { name: /取\s*消/ }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await userEvent.click(screen.getByRole("button", { name: /筛选/ }));
      vi.mocked(payrollApi.period).mockResolvedValueOnce({ start: "2026-11-16", end: "2026-12-15" });
      await userEvent.click(screen.getByRole("button", { name: "下月" }));
      expect(payrollApi.period).toHaveBeenLastCalledWith("2026-11-16", false, expect.any(AbortSignal));
      expect(await screen.findByText("2026-11-16 至 2026-12-15")).toBeVisible();
      expect(document.querySelector(".h5-record__toggle")).toBeVisible();
      expect(screen.getByRole("button", { name: "登记发放" })).toBeVisible();
    });

    it("手机工资展开仅显示有记录的分组并保留待处理订单入口", async () => {
      const row: PayrollRow = {
        user_id: 1, user_name: "员工乙", profit: "0", bonus: "10", deduction: "0", carry: "0",
        gross: "10", result: "10", payable: "10", next_carry: "0", paid: "0", remaining: "10",
        status: "DRAFT", locked_at: null, orders: [
          { order_id: 8, order_no: "HS0008", deferred_from: "2026-10-16", rule: "profit_allocation_rule_02", direction: "LOSS", amount: "0.00" },
          { order_id: 9, order_no: "HS0009", rule: "profit_allocation_rule_02", direction: "PROFIT", amount: "0.00" },
        ], payments: [],
        pending_orders: [{ order_id: 7, order_no: "HS0007", reason: "待调整" }],
        items: [{ id: 31, name: "月奖", kind: "BONUS", amount: "10.00", note: null }],
      };
      vi.mocked(payrollApi.month).mockResolvedValue({
        month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
        summary: payrollSummary(row), items: [row], unidentified_pending_orders: [],
      });
      renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
      expect(await screen.findByText("分润待处理")).toBeVisible();
      expect(screen.queryByRole("button", { name: "登记发放" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "展开详情" }));
      expect(screen.getByRole("button", { name: "登记发放" })).toBeDisabled();
      expect(screen.getByRole("link", { name: "前往处理" })).toHaveAttribute("href", "#/business/ledger?allocation_order_id=7");
      expect(screen.getByRole("heading", { name: "奖金和扣款" })).toBeVisible();
      expect(screen.getByText(/月奖/)).toBeVisible();
      expect(screen.getByText(/HS0008 · 亏损规则2.*补录分润（原月份 2026-10）/)).toBeVisible();
      expect(screen.getByText(/HS0009 · 盈利规则2/)).toBeVisible();
      expect(screen.queryByRole("heading", { name: "发放记录" })).toBeNull();
      expect(screen.queryByText("本月暂无工资明细")).toBeNull();
    });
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

  it("登记工资时可在弹窗重新加载员工名单并继续选择", async () => {
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("暂时不可用"))
      .mockResolvedValue([{ id: 8, username: "staff", display_name: "员工甲", is_active: true }]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("员工名单加载失败");
    const button = await screen.findByRole("button", { name: /登记历史工资|登记奖金/ });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "重新加载" }));
    expect(employeesApi.list).toHaveBeenLastCalledWith({ fresh: true });
    const employee = dialog.getByRole("combobox", { name: "员工" });
    await waitFor(() => expect(employee).toBeEnabled());
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 8, username: "staff", display_name: "员工甲", is_active: true },
      { id: 9, username: "left", display_name: "离职员工", is_active: false },
    ]);
    const calls = vi.mocked(employeesApi.list).mock.calls.length;
    await userEvent.click(employee);
    await waitFor(() => expect(employeesApi.list).toHaveBeenNthCalledWith(calls + 1, { fresh: true }));
    expect(screen.queryByTitle("离职员工")).toBeNull();
    await userEvent.click(await screen.findByTitle("员工甲"));
    expect(dialog.getByTitle("员工甲")).toBeVisible();
    expect(payrollApi.month).toHaveBeenCalledTimes(1);
  });

  it("工资明细包含无效奖金编号时阻止删除，重试只重新读取该员工", async () => {
    const row: PayrollRow = {
      user_id: 1, user_name: "明细员工", profit: "0", bonus: "10", deduction: "0", carry: "0", result: "10",
      gross: "10", payable: "10", next_carry: "0", paid: "0", remaining: "10", status: "DRAFT", locked_at: null,
      pending_orders: [], orders: [], payments: [], items: [],
    };
    const bonus = { id: 31, name: "出勤奖", kind: "BONUS" as const, amount: "10.00", note: null };
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15",
      summary: payrollSummary(row), items: [{ ...row, detail_required: true, pending_order_count: 0 }], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.employee).mockResolvedValueOnce({ ...row, items: [{ ...bonus, id: 0 }] })
      .mockResolvedValueOnce({ ...row, items: [bonus] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const view = renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("明细员工");
    await userEvent.click(view.container.querySelector(".ant-table-row-expand-icon")!);
    expect(await screen.findByText("工资明细数据不完整，请重新加载")).toBeVisible();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("button", { name: "删除" })).toBeEnabled();
    expect(payrollApi.month).toHaveBeenCalledOnce();
    expect(payrollApi.employee).toHaveBeenCalledTimes(2);
  });

  it("删除奖金须先确认，取消不会删除", async () => {
    const row = { user_id: 1, user_name: "测试员工", profit: "0", bonus: "10", deduction: "0", carry: "0", result: "10", gross: "10", payable: "10", next_carry: "0", paid: "0", remaining: "10", status: "DRAFT", locked_at: null, pending_orders: [], items: [{ id: 31, name: "奖金", kind: "BONUS", amount: "10.00", note: "" }], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [{ ...row, items: [], detail_required: true, pending_order_count: 0 }], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.employee).mockClear().mockResolvedValue(row);
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const view = renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("测试员工");
    expect(payrollApi.employee).not.toHaveBeenCalled();
    await userEvent.click(view.container.querySelector(".ant-table-row-expand-icon")!);
    await waitFor(() => expect(payrollApi.employee).toHaveBeenCalledWith("2026-10-16", 1, expect.any(AbortSignal)));
    await userEvent.click(await screen.findByRole("button", { name: "删除" }));
    expect(payrollApi.removeItem).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(payrollApi.removeItem).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(payrollApi.removeItem).toHaveBeenCalledWith(31));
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

  it("登记弹窗打开时锁定工资月份，关闭后恢复切换", async () => {
    const row = { user_id: 1, user_name: "月份员工", profit: "100", bonus: "0", deduction: "0", carry: "0",
      result: "100", gross: "100", payable: "100", next_carry: "0", paid: "0", remaining: "100", status: "DRAFT",
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("月份员工");
    await userEvent.click(screen.getByRole("button", { name: "登记发放" }));
    expect(screen.getByRole("button", { name: "上月" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下月" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "本月" })).toBeDisabled();
    expect(screen.getByLabelText("选择工资月份")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: "下月" })).toBeEnabled();
  });

  it("结算期间禁止编辑或停用工资项目，完成后重新加载工资", async () => {
    const row = { user_id: 2, user_name: "待结算员工", profit: "0", bonus: "0", deduction: "0", carry: "0",
      result: "0", gross: "0", payable: "0", next_carry: "0", paid: "0", remaining: "0", status: "DRAFT",
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    let finish!: (value: never) => void;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([{ id: 3, name: "业绩奖", kind: "BONUS", active: true }]);
    vi.mocked(payrollApi.settle).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("待结算员工");
    const initialLoads = vi.mocked(payrollApi.month).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "确认结算" }));
    expect(payrollApi.settle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "下月" })).toBeDisabled();
    expect(screen.getByLabelText("选择工资月份")).toBeDisabled();
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "停用" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增工资项目" })).toBeDisabled();
    await act(async () => { finish({} as never); });
    await waitFor(() => expect(payrollApi.month).toHaveBeenCalledTimes(initialLoads + 1));
    expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled();
  });

  it("结算成功后工资刷新失败不展示旧状态，重试只读工资", async () => {
    const row = { user_id: 2, user_name: "结算员工", profit: "0", bonus: "0", deduction: "0", carry: "0",
      result: "0", gross: "0", payable: "0", next_carry: "0", paid: "0", remaining: "0", status: "DRAFT",
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    const salary = { month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] };
    vi.mocked(payrollApi.month).mockResolvedValueOnce(salary)
      .mockRejectedValueOnce(new Error("工资刷新失败"))
      .mockResolvedValueOnce({ ...salary, items: [{ ...row, status: "SETTLED", locked_at: "2026-11-16" }] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(payrollApi.settle).mockResolvedValueOnce({} as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "确认结算" }));
    expect(await screen.findByText("工资刷新失败")).toBeVisible();
    expect(screen.queryByText("结算员工")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("结算员工")).toBeVisible();
    expect(screen.queryByRole("button", { name: "确认结算" })).toBeNull();
    expect(payrollApi.settle).toHaveBeenCalledTimes(1);
  });

  it("切换工资月份期间及失败后禁用旧期写入，重试仍加载目标月份", async () => {
    const row = { user_id: 1, user_name: "旧期员工", profit: "100", bonus: "0", deduction: "0", carry: "0",
      result: "100", gross: "100", payable: "100", next_carry: "0", paid: "0", remaining: "100", status: "DRAFT",
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    let fail!: (error: Error) => void;
    vi.mocked(payrollApi.period).mockResolvedValueOnce({ start: "2026-10-16", end: "2026-11-15" })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
      .mockResolvedValueOnce({ start: "2026-11-16", end: "2026-12-15" });
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("旧期员工");
    await userEvent.click(screen.getByRole("button", { name: "下月" }));
    expect(screen.getByRole("button", { name: "奖金/扣款" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "登记发放" })).toBeDisabled();
    await act(async () => { fail(new Error("月份读取失败")); });
    await screen.findByRole("button", { name: "重新加载" });
    expect(screen.getByRole("button", { name: "奖金/扣款" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "登记发放" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("2026-11-16 至 2026-12-15")).toBeInTheDocument();
    expect(payrollApi.period).toHaveBeenLastCalledWith("2026-11-16", false, expect.any(AbortSignal));
  });

  it("工资发放明细不提供撤销入口", async ({ onTestFinished }) => {
    const useRealSession = sessionState.useSession;
    const session = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({ ...useRealSession(), can: () => true }));
    onTestFinished(() => { session.mockRestore(); });
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00",
      carry: "0.00", gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00",
      paid: "100.00", remaining: "0.00", status: "PAID", locked_at: "2026-11-01", pending_orders: [],
      items: [], orders: [], payments: [{ id: 9, cashflow_id: 9, occurred_on: "2026-11-01", pool_id: 1, amount: "100.00", flow_no: "ZC001", operator: "admin", note: null, voided_at: null }] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const view = renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("小王");
    await userEvent.click(view.container.querySelector(".ant-table-row-expand-icon")!);
    expect(await screen.findByRole("button", { name: "播放发放凭证1" })).toBeEnabled();
    expect(await screen.findByText(/ZC001/)).toBeInTheDocument();
    expect(await screen.findByText(/已锁定/)).toBeInTheDocument();
    expect([...view.container.querySelectorAll("button")].some(button => button.textContent === "撤销")).toBe(false);
  });

  it("没有工资记录时仍显示在职员工并可登记项目", async () => {
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(), items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 8, username: "staff", display_name: "在职员工", is_active: true },
      { id: 9, username: "left", display_name: "已离职员工", is_active: false },
    ]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("在职员工")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "工资发放" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 3, name: "工资项目" })).toBeInTheDocument();
    expect(screen.queryByText("已离职员工")).not.toBeInTheDocument();
    expect(screen.getByText("未登记")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "奖金/扣款" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "确认结算" })).not.toBeInTheDocument();
  });

  it("历史月份提供工资登记入口并说明发放后才记录流水", async () => {
    vi.mocked(payrollApi.period).mockResolvedValue({ start: "2026-09-16", end: "2026-10-15" });
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-09-16", period_start: "2026-09-16", period_end: "2026-10-15", summary: { ...payrollSummary(), is_historical: true }, items: [], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "staff", display_name: "历史员工", is_active: false }]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    // 历史月份切换是异步的，等期间切换与加载结束后按钮才可用。
    const button = await screen.findByRole("button", { name: "登记历史工资" });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText(/发放后才生成资金流水/)).toBeInTheDocument();
    await userEvent.click(button);
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("combobox", { name: "员工" }));
    expect(await screen.findByTitle("历史员工")).toBeVisible();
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

  it("分润待处理时显示提醒并禁止发放", async () => {
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00",
      carry: "0.00", adjustment: "0.00", gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00",
      paid: "0.00", remaining: "100.00", status: "DRAFT", locked_at: null,
      pending_orders: [{ order_id: 7, order_no: "HS0007", reason: "待调整" }], pending_adjustments: [],
      items: [], orders: [], adjustments: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: { ...payrollSummary(row), payday: 10 }, items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    expect(await screen.findByText("小王")).toBeInTheDocument();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const pending = screen.getByRole("button", { name: "分润待处理（1 笔）" });
    expect(screen.getByRole("combobox", { name: "工资员工" }).closest(".ant-select")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "工资发放状态" }).closest(".ant-select")).toBeVisible();
    await user.click(pending);
    expect(await screen.findByRole("link", { name: /HS0007/ })).toHaveAttribute("href", "#/business/ledger?allocation_order_id=7");
    await user.click(pending);
    expect(pending).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "登记发放" })).toBeDisabled();
  });

  it("登记发放时提交选定的资金账户和工资金额", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00",
      carry: "0.00", adjustment: "0.00", gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00",
      paid: "0.00", remaining: "100.00", status: "DRAFT", locked_at: null,
      pending_orders: [], pending_adjustments: [], items: [], orders: [], adjustments: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: { ...payrollSummary(row), payday: 10 }, items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(payrollApi.pay).mockResolvedValue({} as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[{ id: 1, code: "P1", name: "工资账户", status: "ACTIVE" }]}
      balances={{ 1: { pool_id: 1, pool_code: "P1", income: "0.00", expense: "0.00", transfer_in: "0.00", transfer_out: "0.00", available: "0.00", deposit_held: "0.00" } }} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("小王");
    await user.click(screen.getByRole("button", { name: "登记发放" }));
    const dialog = within(screen.getByRole("dialog", { name: "登记工资发放" }));
    expect(dialog.getByText("2026-10-16 至 2026-11-15")).toBeVisible();
    expect(dialog.getByText("待发金额")).toBeVisible();
    expect((await dialog.findAllByText("发放凭证")).length).toBeGreaterThan(0);
    expect(dialog.getByText("仅登记发放，不自动转账")).toBeVisible();
    await user.click(screen.getByRole("combobox", { name: "付款账户" }));
    await user.click(await screen.findByText("工资账户"));
    expect(screen.getByText("该账户可用余额不足，登记后余额可能为负。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认登记发放" }));
    await waitFor(() => expect(payrollApi.pay).toHaveBeenCalledWith(expect.any(String), 1,
      expect.objectContaining({ pool_id: 1, amount: "100.00" }), expect.any(String)));
  });

  it.each([
    ["0.00", "金额必须大于 0"],
    ["100.01", "发放金额不能超过待发金额"],
    ["100.00", "付款账户已不可用，请重新选择"],
  ])("发放 %s 时提示%s", async (amount, error) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00", carry: "0.00",
      gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00", paid: "0.00", remaining: "100.00",
      status: "DRAFT", locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const pools = [{ id: 1, code: "P1", name: "工资账户", status: "ACTIVE" }];
    const reloadFunds = async () => {};
    const view = renderPanel(<PayrollPanel pools={pools} fundsReady reloadFunds={reloadFunds} />, { user: "admin" });
    await user.click(await screen.findByRole("button", { name: "登记发放" }));
    await user.click(screen.getByRole("combobox", { name: "付款账户" }));
    await user.click(await screen.findByText("工资账户"));
    const input = screen.getByLabelText("员工实发金额");
    await user.clear(input);
    await user.type(input, amount);
    if (amount === "100.00") {
      view.rerender(<PayrollPanel pools={pools.map(pool => ({ ...pool, status: "DISABLED" }))} fundsReady reloadFunds={reloadFunds} />);
    }
    await user.click(screen.getByRole("button", { name: "确认登记发放" }));
    expect(await screen.findByText(error)).toBeVisible();
    expect(payrollApi.pay).not.toHaveBeenCalled();
  });

  it("资金资料失效时禁止发放并在弹窗内提示，恢复后可继续", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00", carry: "0.00",
      gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00", paid: "0.00", remaining: "100.00",
      status: "DRAFT", locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const pools = [{ id: 1, code: "P1", name: "工资账户", status: "ACTIVE" }];
    const reloadFunds = async () => {};
    const view = renderPanel(<PayrollPanel pools={pools} fundsReady={false} reloadFunds={reloadFunds} />, { user: "admin" });
    await screen.findByText("小王");
    expect(screen.getByRole("button", { name: "登记发放" })).toBeDisabled();
    view.rerender(<PayrollPanel pools={pools} fundsReady reloadFunds={reloadFunds} />);
    await user.click(screen.getByRole("button", { name: "登记发放" }));
    view.rerender(<PayrollPanel pools={pools} fundsReady={false} reloadFunds={reloadFunds} />);
    expect(await screen.findByText("资金账户或余额未就绪，请重新加载后再登记发放。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认登记发放" })).toBeDisabled();
    expect(payrollApi.pay).not.toHaveBeenCalled();
    view.rerender(<PayrollPanel pools={pools} fundsReady reloadFunds={reloadFunds} />);
    expect(screen.getByRole("button", { name: "确认登记发放" })).toBeEnabled();
  });

  it("切换页面后工资发放成功仍刷新资金余额", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const row = { user_id: 1, user_name: "小王", profit: "100.00", bonus: "0.00", deduction: "0.00", carry: "0.00",
      gross: "100.00", result: "100.00", payable: "100.00", next_carry: "0.00", paid: "0.00", remaining: "100.00",
      status: "DRAFT", locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    let finish!: (value: never) => void;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([]);
    vi.mocked(payrollApi.pay).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const reloadFunds = vi.fn().mockRejectedValue(new Error("余额不可用"));
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    const view = renderPanel(<PayrollPanel fundsReady pools={[{ id: 1, code: "P1", name: "工资账户", status: "ACTIVE" }]} reloadFunds={reloadFunds} />, { user: "admin" });
    await screen.findByText("小王");
    await user.click(screen.getByRole("button", { name: "登记发放" }));
    await user.click(screen.getByRole("combobox", { name: "付款账户" }));
    await user.click(await screen.findByText("工资账户"));
    await user.click(screen.getByRole("button", { name: "确认登记发放" }));
    await waitFor(() => expect(payrollApi.pay).toHaveBeenCalled());
    view.unmount();
    await act(async () => { finish({} as never); });
    expect(reloadFunds).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith("工资发放已登记，但资金余额刷新失败，请手动刷新");
    warning.mockRestore();
  });

  it("奖金登记失败后重试沿用同一请求键", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const row = { user_id: 1, user_name: "小王", profit: "0", bonus: "0", deduction: "0", carry: "0",
      result: "0", gross: "0", payable: "0", next_carry: "0", paid: "0", remaining: "0", status: "DRAFT",
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [] } as PayrollRow;
    vi.mocked(payrollApi.month).mockResolvedValue({ month: "2026-10-16", period_start: "2026-10-16", period_end: "2026-11-15", summary: payrollSummary(row), items: [row], unidentified_pending_orders: [] });
    vi.mocked(payrollApi.projects).mockResolvedValue([{ id: 3, name: "业绩奖", kind: "BONUS", active: true }]);
    vi.mocked(payrollApi.addItem).mockRejectedValueOnce(new Error("网络失败")).mockResolvedValueOnce({} as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderPanel(<PayrollPanel fundsReady pools={[]} reloadFunds={async () => {}} />, { user: "admin" });
    await screen.findByText("小王");
    await user.click(screen.getByRole("button", { name: "奖金/扣款" }));
    await user.click(screen.getByRole("combobox", { name: "工资项目" }));
    const projectOptions = await screen.findAllByText("业绩奖（奖金）");
    await user.click(projectOptions[projectOptions.length - 1]);
    await user.type(screen.getByRole("textbox", { name: "金额" }), "120");
    await user.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(payrollApi.addItem).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "确认登记" }));
    await waitFor(() => expect(payrollApi.addItem).toHaveBeenCalledTimes(2));
    expect(vi.mocked(payrollApi.addItem).mock.calls[0][2].recognized_on).toBe("2026-10-16");
    expect(vi.mocked(payrollApi.addItem).mock.calls[0][3]).toBe(vi.mocked(payrollApi.addItem).mock.calls[1][3]);
  });
});

it("工资批次草稿不能发放，已核算只允许有权限的员工续发余款", () => {
  const permissions = { canManage: true, canPay: true, canConfirm: true };
  const row = { payable: "100", remaining: "40", locked_at: null };
  const draft = payrollRowActions(false, permissions);
  expect(draft.canEditRow(row)).toBe(true);
  expect(draft.canPayRow(row)).toBe(false);
  expect(draft.canSettleRow({ ...row, payable: "0" })).toBe(false);
  const locked = { ...row, locked_at: "2027-01-01T10:00:00" };
  const batch = payrollRowActions(true, permissions);
  expect(batch.canEditRow(locked)).toBe(false);
  expect(batch.canPayRow(locked)).toBe(true);
  expect(batch.canPayRow({ ...locked, remaining: "0" })).toBe(false);
  expect(payrollRowActions(true, { ...permissions, canPay: false }).showActions).toBe(false);
});

it("工作室核算默认上月，预览不付款，确认后选择原核算记录", async () => {
  const previous = dayjs().subtract(1, "month");
  const start = previous.startOf("month").format("YYYY-MM-DD");
  const end = previous.endOf("month").format("YYYY-MM-DD");
  vi.mocked(payrollApi.batches).mockResolvedValue([]);
  vi.mocked(payrollApi.previewBatch).mockResolvedValue({ start, end, total: "88.00", revision: "salary-version",
    items: [{ user_id: 1, user_name: "核算测试员工", payable: "88", profit: "80", bonus: "8", deduction: "0", carry: "0" } as PayrollRow] });
  vi.mocked(payrollApi.confirmBatch).mockResolvedValue({ start, end });
  const select = vi.fn();
  renderPanel(<PayrollBatchModal canConfirm close={vi.fn()} select={select} />, { user: "admin" });
  const preview = await screen.findByRole("button", { name: "预览工资" });
  await waitFor(() => expect(preview).toBeEnabled());
  await userEvent.click(preview);
  expect(await screen.findByText("核算测试员工")).toBeVisible();
  expect(payrollApi.previewBatch).toHaveBeenCalledWith(start, end);
  expect(payrollApi.confirmBatch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "确认全员核算" }));
  expect(payrollApi.confirmBatch).toHaveBeenCalledWith(start, end, "salary-version");
  expect(select).toHaveBeenCalledWith(start);
});
