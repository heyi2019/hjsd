import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { resolveMockOnce } from "@fixtures/mock-api";
import { installmentTotals } from "@fixtures/api-responses";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";
import { useContractTableController } from "@/business/installments/useContractTableController";
import type { Installment } from "@/shared/api/types/installments";

import { poolsApi } from "@/shared/api/pools.api";
import { installmentsApi } from "@/shared/api/installments.api";
const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<import("@/shared/api/types/installments").Installment[]>>();
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/api-responses";
import { setAntdDateRange } from "@fixtures/antdRange";
vi.mock("@/shared/api/download", () => ({ downloadBlob: vi.fn() }));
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
vi.mock("@/shared/api/stocks.api");

/**
 * 测试替身：模拟后端 action_availability 下发 available_actions（口径与后端纯函数一致，
 * 已穷举对拍）。生产前端只回显、不判定；这里按最终 status/dispositions/schedules
 * 重新计算，避免各处 spread 覆盖 status 后动作与状态失配。
 */
function withBackendActions<T extends {
  status: string;
  dispositions?: { action: string }[];
  schedules?: { status: string }[];
}>(rows: T[]): Installment[] {
  return rows.map((row) => {
    const disps = (row.dispositions ?? []).map((d) => d.action);
    const acts: string[] = [];
    if (!["SETTLED", "DELIVERED", "CLOSED", "CANCELLED"].includes(row.status)) acts.push("pay");
    if (row.status === "SETTLED") acts.push("deliver");
    const hasRec = disps.includes("RECOVER");
    if (["OVERDUE", "DEFAULTED"].includes(row.status) && !hasRec) acts.push("recover");
    if (["PENDING", "ACTIVE", "OVERDUE"].includes(row.status)) acts.push("cancel", "settle_early");
    if (row.status === "OVERDUE") acts.push("default");
    return {
      ...row,
      display_status: row.status,
      available_actions: acts,
      schedules: (row.schedules ?? []).map((s) => ({
        ...s,
        display_status: s.status,
        available_actions: ["CANCELLED", "CLOSED", "DELIVERED", "SETTLED"].includes(row.status) || ["PAID", "WAIVED"].includes(s.status) ? [] : ["waive", "extend"],
      })),
    } as unknown as Installment;
  });
}

const installments = [
  {
    id: 1,
    inst_no: "HS0001-INS01",
    contract_type: "STOCK_SALE",
    order_id: 10,
    down_payment: "100.00",
    principal: "300.00",
    service_fee: "0.00",
    per_period_service_fee: "0.00",
    per_period: "50.00",
    periods: 4,
    paid_amount: "150.00",
    total_receivable: "300.00",
    remaining_receivable: "150.00",
    status: "ACTIVE",
  },
  {
    id: 2,
    inst_no: "HS0002-INS01",
    contract_type: "STOCK_SALE",
    order_id: 10,
    down_payment: "0.00",
    principal: "200.00",
    service_fee: "0.00",
    per_period_service_fee: "0.00",
    per_period: "100.00",
    periods: 2,
    paid_amount: "200.00",
    total_receivable: "200.00",
    remaining_receivable: "0.00",
    status: "DELIVERED",
  },
].map((item) => ({
  ...item,
  order: {
    id: item.order_id,
    order_no: "HS-2026-0010",
    order_type: "HS",
    trade_date: "2026-10-01",
  },
  schedules: [],
  dispositions: [],
  operation_operators: [],
}));

beforeEach(() => {
  vi.clearAllMocks();
  seedOrderFormFields();
  vi.mocked(poolsApi.list).mockResolvedValue([
    { id: 1, name: "默认账户", code: "A", status: "ACTIVE", pool_type: "OTHER", is_default: true },
    { id: 2, name: "收款账户乙", code: "B", status: "ACTIVE", pool_type: "OTHER", is_default: false },
  ]);
  installmentListFixture.mockResolvedValue(withBackendActions(installments));
  vi.mocked(installmentsApi.page).mockImplementation(async ({ limit, offset, sort_desc, ...filters }) => {
    const rows = await installmentListFixture(filters);
    const sorted = [...rows].sort((a, b) => sort_desc ? b.id - a.id : a.id - b.id);
    return pageResponse(sorted.slice(offset, offset + limit), { total: sorted.length, limit, offset });
  });
  // 合计由服务端下发（Decimal 聚合）；「300+200」这类算术的契约在
  // backend tests/v1/test_installment_totals.py，前端只验展示。
  vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals({
    total_receivable: "500.00",
    total_paid: "350.00",
    total_remaining: "150.00",
    total_count: 2,
  }));
  vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([{ id: 10, order_no: "HS-2026-0010", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE" }], { limit: 500 }) as never);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "管理员", is_active: true },
  ]);
});

describe("InstallmentsPanel：剩余动作流加深", () => {
  const baseInstallment = {
    id: 1,
    inst_no: "HS0001-INS01",
    contract_type: "STOCK_SALE",
    order_id: 10,
    down_payment: "100.00",
    principal: "300.00",
    service_fee: "0.00",
    per_period_service_fee: "0.00",
    per_period: "50.00",
    periods: 4,
    paid_amount: "150.00",
    status: "ACTIVE",
    total_receivable: "300.00",
    remaining_receivable: "100.00",
    final_period_adjustment: "0.00",
    waived_amount: "0.00",
    bad_debt_amount: "0.00",
    order: {
      id: 10,
      order_no: "HS-2026-0010",
      order_type: "HS",
      trade_date: "2026-10-01",
      account_business_mode: "SELF",
      account_game_type: "王者荣耀",
      account_game_account: "abc",
      party_name: "张三",
    },
    schedules: [
      { id: 1, installment_id: 1, period_no: 0, due_on: "2026-10-01", due_amount: "100.00", received_amount: "0.00", status: "PENDING" },
    ],
    dispositions: [],
    operation_operators: [],
  };

  const order = {
    id: 10,
    order_no: "HS-2026-0010",
    order_type: "HS",
    account_business_mode: "SELF",
    account_game_type: "王者荣耀",
    account_game_account: "abc",
    party_name: "张三",
    trade_date: "2026-10-01",
    status: "ACTIVE",
  };

  let ui: ReturnType<typeof userEvent.setup>;
  let successSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    successSpy = vi.spyOn(message, "success").mockImplementation(() => undefined as never);
    errorSpy = vi.spyOn(message, "error").mockImplementation(() => undefined as never);
    vi.clearAllMocks();
    seedOrderFormFields();
    installmentListFixture.mockResolvedValue(withBackendActions([{ ...baseInstallment }]));
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([order], { limit: 500 }) as never);
  });

  afterEach(() => {
    successSpy.mockRestore();
    errorSpy.mockRestore();
  });

  /** 取当前可见（open）的 Modal 内容节点，按标题子串定位，避免命中关闭态的隐藏 Modal。 */
  function openModal(substr: string): HTMLElement {
    const modals = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-content"));
    const m = modals.find((el) => el.textContent?.includes(substr));
    if (!m) throw new Error(`modal not found: ${substr}`);
    return m;
  }

  describe("InstallmentsPanel：剩余动作流加深", () => {
    it("登记回收（OVERDUE 合约）提交调用 recover 并提示", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([
        { ...baseInstallment, status: "OVERDUE" },
      ]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getByRole("button", { name: /登记回收/ }));
      const modal = openModal("逾期回收");
      await ui.clear(within(modal).getByLabelText("回收日期"));
      await ui.type(within(modal).getByLabelText("回收日期"), "2026-10-15");
      await ui.type(within(modal).getByLabelText("回收成本"), "200");
      await ui.type(within(modal).getByLabelText("回收说明"), "逾期未付");
      await ui.click(within(modal).getByRole("button", { name: /确认回收/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.recover)).toHaveBeenCalledWith(
        1,
        { occurred_on: "2026-10-15", recovery_cost: "200", note: "逾期未付", form_extra: undefined, operator_user_ids: [1] },
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("逾期账号已登记回收");
    });

    it("提前结清提交调用 settleEarly 并提示", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([{ ...baseInstallment, last_payment_pool_id: 2 }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getByRole("button", { name: /提前结清/ }));
      const modal = openModal("提前结清");
      expect(await within(modal).findByText("收款账户乙")).toBeVisible();
      await ui.click(within(modal).getByRole("combobox", { name: "本次收款账户" }));
      await ui.click(await screen.findByText("默认账户", { selector: ".ant-select-item-option-content" }));
      await ui.clear(within(modal).getByLabelText("结清日期"));
      await ui.type(within(modal).getByLabelText("结清日期"), "2026-10-20{enter}");
      await ui.click(within(modal).getByRole("button", { name: /确认提前结清/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.settleEarly)).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ paid_on: "2026-10-20", pool_id: 1 }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("已提前结清，剩余应收一次性收清");
    });

    it("登记违约提交调用 markDefault 并提示", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "OVERDUE" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getByRole("button", { name: /登记违约/ }));
      const modal = openModal("登记违约");
      await ui.type(within(modal).getByLabelText("违约原因"), "长期失联");
      await ui.click(within(modal).getByRole("button", { name: /确认登记违约/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.markDefault)).toHaveBeenCalledWith(
        1,
        { reason: "长期失联", form_extra: undefined, operator_user_ids: [1] },
      ));
      expect(successSpy).toHaveBeenCalledWith("已登记违约，合约进入 DEFAULTED");
    });

    it("未逾期合约不允许登记违约", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "ACTIVE" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      expect(screen.getByRole("button", { name: /登记违约/ })).toBeDisabled();
    });

    it("期次减免金额为零时显示提示并阻止请求", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(document.querySelector(".ant-table-row-expand-icon") as HTMLElement);
      await ui.click(await screen.findByRole("button", { name: /减免/ }));
      const modal = openModal("期次减免");
      await ui.type(within(modal).getByLabelText("减免金额"), "0.00");
      await ui.type(within(modal).getByLabelText("减免原因"), "协商减免");
      await ui.click(within(modal).getByRole("button", { name: /确认减免/ }));
      expect(await within(modal).findByText("减免金额必须大于 0")).toBeVisible();
      expect(installmentsApi.waiveSchedule).not.toHaveBeenCalled();
    });

    it("期次减免（展开行）提交调用 waiveSchedule 并提示", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      const expand = document.querySelector(".ant-table-row-expand-icon") as HTMLElement;
      await ui.click(expand);
      const waiveBtn = await screen.findByRole("button", { name: /减免/ });
      await ui.click(waiveBtn);
      const modal = openModal("期次减免");
      await ui.type(within(modal).getByLabelText("减免金额"), "20.00");
      await ui.clear(within(modal).getByLabelText("减免日期"));
      await ui.type(within(modal).getByLabelText("减免日期"), "2026-10-21");
      await ui.type(within(modal).getByLabelText("减免原因"), "协商减免");
      await ui.click(within(modal).getByRole("button", { name: /确认减免/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.waiveSchedule)).toHaveBeenCalledWith(
        1,
        0,
        expect.objectContaining({ amount: "20.00", reason: "协商减免" }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("期次减免已登记");
    });

    it("期次展期（展开行）提交调用 extendSchedule 并提示", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      const expand = document.querySelector(".ant-table-row-expand-icon") as HTMLElement;
      await ui.click(expand);
      const extendBtn = await screen.findByRole("button", { name: /展期/ });
      await ui.click(extendBtn);
      const modal = openModal("期次展期");
      await ui.clear(within(modal).getByLabelText("新到期日"));
      await ui.type(within(modal).getByLabelText("新到期日"), "2026-11-30");
      await ui.type(within(modal).getByLabelText("展期原因"), "客户申请");
      await ui.click(within(modal).getByRole("button", { name: /确认展期/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.extendSchedule)).toHaveBeenCalledWith(
        1,
        0,
        expect.objectContaining({ new_due_on: "2026-11-30", reason: "客户申请" }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("期次展期已登记");
    });
    it("回收后不展示手动登记出售入口", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([
        { ...baseInstallment, status: "CLOSED", dispositions: [{ id: 1, installment_id: 1, account_id: 2, action: "RECOVER", occurred_on: "2026-10-12", note: "回收" }] },
      ]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      expect(screen.queryByRole("button", { name: /登记出售/ })).not.toBeInTheDocument();
    });

  });
});
