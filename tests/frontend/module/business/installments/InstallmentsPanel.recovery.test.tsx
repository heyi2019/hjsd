import * as session from "@/shared/state/session";
import { today } from "@/shared/lib/format";
import { installmentListFixture, withBackendActions } from "@fixtures/business/installments/installmentsPanelSetup";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";

import { installmentsApi } from "@/shared/api/installments.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/shared/api/api-responses";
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

describe("InstallmentsPanel：剩余动作流加深", () => {
  const baseInstallment = {
    revision: "old-revision",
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
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(screen.getByRole("button", { name: /登记回收/ }));
      vi.mocked(installmentsApi.recover).mockResolvedValueOnce({
        id: 9, installment_id: 1, account_id: 2, action: "RECOVER", occurred_on: today(), related_order_id: 77, note: "逾期未付",
      });
      const modal = openModal("逾期回收");
      expect(within(modal).getByLabelText("回收日期").closest(".ant-form-item")).toHaveClass("ant-form-item-hidden");
      await ui.type(within(modal).getByLabelText("回收成本"), "200");
      expect(within(modal).getByText(/预计登记坏账/)).toHaveTextContent("¥150.00");
      const explanation = within(modal).getByLabelText("回收说明");
      await ui.type(explanation, "   ");
      await ui.click(within(modal).getByRole("button", { name: "确认回收" }));
      expect(await within(modal).findByText("请填写回收说明")).toBeVisible();
      expect(installmentsApi.recover).not.toHaveBeenCalled();
      expect(within(modal).getByLabelText("回收成本")).toHaveValue("200");
      await ui.type(explanation, "逾期未付");
      await ui.click(within(modal).getByRole("button", { name: /确认回收/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.recover)).toHaveBeenCalledWith(
        1,
        { expected_revision: "old-revision", occurred_on: today(), recovery_cost: "200", note: "逾期未付", form_extra: undefined, operator_user_ids: [1] },
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("逾期账号已登记回收");
      vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("模拟详情未加载"));
      vi.mocked(ordersApi.get).mockRejectedValueOnce(new Error("模拟详情未加载"));
      await ui.click(await screen.findByRole("button", { name: "查看新库存订单" }));
      await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(77, expect.objectContaining({ fresh: true })));
    });

    it.each([true, false])("合约回收记录按订单查看权限显示关联订单入口：%s", async (readOrder) => {
      const useSession = session.useSession;
      const spy = vi.spyOn(session, "useSession").mockImplementation(() => {
        const current = useSession();
        return { ...current, can: permission => permission === "order.read" ? readOrder : current.can(permission) };
      });
      try {
        installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "CLOSED", dispositions: [
          { id: 9, action: "RECOVER", occurred_on: today(), related_order_id: 77 },
          { id: 10, action: "RECOVER", occurred_on: today(), related_order_id: null },
        ] }]));
        renderLight(<InstallmentsPanel />, { user: "admin" });
        await screen.findByText("HS0001-INS01");
        await ui.click(document.querySelector(".ant-table-row-expand-icon") as HTMLElement);
        expect(screen.getByText(/处置记录/)).toBeVisible();
        expect(screen.queryAllByRole("button", { name: "查看新库存订单" })).toHaveLength(readOrder ? 1 : 0);
      } finally {
        spy.mockRestore();
      }
    });

    it("提前结清提交调用 settleEarly 并提示", async () => {
      const [first] = baseInstallment.schedules;
      installmentListFixture.mockResolvedValue(withBackendActions([{ ...baseInstallment, revision: "snapshot-a", last_payment_pool_id: 2,
        schedules: [
          { ...first, period_no: 2, received_amount: "10.00", waived_amount: "20.00" },
          { ...first, period_no: 1, received_amount: "100.00" },
          { ...first, period_no: 0, due_amount: "30.00" },
        ],
      }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(screen.getByRole("button", { name: /提前结清/ }));
      const modal = openModal("提前结清");
      expect(within(modal).getByText(/本次收款金额/)).toHaveTextContent(/100.00.*共 2 期/);
      await ui.click(within(modal).getByText("查看逐期收款明细"));
      const entries = within(modal).getAllByRole("listitem");
      expect(entries.map(entry => entry.textContent)).toEqual(["首付 · ¥30.00", "第 2 期 · ¥70.00"]);
      expect(await within(modal).findByText("收款账户乙")).toBeVisible();
      await ui.click(within(modal).getByRole("combobox", { name: "本次收款账户" }));
      await ui.click(await screen.findByText("默认账户", { selector: ".ant-select-item-option-content" }));
      expect(within(modal).getByLabelText("结清日期").closest(".ant-form-item")).toHaveClass("ant-form-item-hidden");
      await ui.click(within(modal).getByRole("button", { name: /确认提前结清/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.settleEarly)).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ paid_on: today(), pool_id: 1, expected_revision: "snapshot-a" }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("已提前结清，剩余应收一次性收清");
    });

    it("登记违约提交调用 markDefault 并提示", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "OVERDUE" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(screen.getByRole("button", { name: /登记违约/ }));
      const modal = openModal("登记违约");
      await ui.type(within(modal).getByLabelText("违约原因"), "长期失联");
      await ui.click(within(modal).getByRole("button", { name: /确认登记违约/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.markDefault)).toHaveBeenCalledWith(
        1,
        { expected_revision: "old-revision", reason: "长期失联", form_extra: undefined, operator_user_ids: [1] },
      ));
      expect(successSpy).toHaveBeenCalledWith("合约状态已更新为“已违约”");
    });

    it("未逾期合约不允许登记违约", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "ACTIVE" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      expect(screen.getByRole("button", { name: /登记违约/ })).toBeDisabled();
    });


    it("期次减免（展开行）提交调用 waiveSchedule 并提示", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      const expand = document.querySelector(".ant-table-row-expand-icon") as HTMLElement;
      await ui.click(expand);
      const waiveBtn = await screen.findByRole("button", { name: /减免/ });
      await ui.click(waiveBtn);
      const modal = openModal("期次减免");
      expect(within(modal).getByText("期次减免 · 首付")).toBeVisible();
      const amount = within(modal).getByLabelText("减免金额");
      await ui.type(amount, "100.01");
      expect(await within(modal).findByText("减免金额不能超过 ¥100.00")).toBeVisible();
      await ui.clear(amount);
      await ui.type(amount, "0.00");
      await ui.type(within(modal).getByLabelText("减免原因"), "协商减免");
      await ui.click(within(modal).getByRole("button", { name: /确认减免/ }));
      expect(await within(modal).findByText("减免金额必须大于 0")).toBeVisible();
      expect(installmentsApi.waiveSchedule).not.toHaveBeenCalled();
      await ui.clear(amount);
      await ui.type(amount, "20.00");
      expect(await within(modal).findByText(/减免后仍需收 ¥80.00/)).toBeVisible();
      await ui.clear(within(modal).getByLabelText("减免日期"));
      await ui.type(within(modal).getByLabelText("减免日期"), "2026-10-21");
      await ui.click(within(modal).getByRole("button", { name: /确认减免/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.waiveSchedule)).toHaveBeenCalledWith(
        1,
        0,
        expect.objectContaining({ expected_revision: "old-revision", amount: "20.00", reason: "协商减免" }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("期次减免已登记");
    });

    it("期次展期（展开行）提交调用 extendSchedule 并提示", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      const expand = document.querySelector(".ant-table-row-expand-icon") as HTMLElement;
      await ui.click(expand);
      const extendBtn = await screen.findByRole("button", { name: /延期/ });
      await ui.click(extendBtn);
      const modal = openModal("延期");
      expect(within(modal).getByText("延期 · 首付")).toBeVisible();
      await ui.clear(within(modal).getByLabelText("新到期日"));
      await ui.type(within(modal).getByLabelText("新到期日"), "2026-11-30");
      await ui.type(within(modal).getByLabelText("延期原因"), "客户申请");
      await ui.click(within(modal).getByRole("button", { name: /确认延期/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.extendSchedule)).toHaveBeenCalledWith(
        1,
        0,
        expect.objectContaining({ expected_revision: "old-revision", new_due_on: "2026-11-30", reason: "客户申请" }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("延期已登记");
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
