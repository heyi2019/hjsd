import { payrollSummary } from "./payrollFixtures";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PayrollPanel } from "@/finance/payroll/PayrollPanel";
import { payrollApi, type PayrollRow } from "@/shared/api/payroll.api";
import { employeesApi } from "@/shared/api/org.api";
import { renderLight as renderPanel } from "@fixtures/shared/render";

describe("工资发放", () => {
  beforeEach(() => {
    vi.mocked(payrollApi.period).mockResolvedValue({ start: "2026-10-16", end: "2026-11-15" });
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
});
