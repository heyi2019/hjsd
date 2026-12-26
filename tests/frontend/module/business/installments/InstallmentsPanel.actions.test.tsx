import { installmentListFixture, withBackendActions } from "@fixtures/business/installments/installmentsPanelSetup";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";
import { installmentsApi } from "@/shared/api/installments.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/shared/api/api-responses";
import { setAntdDateRange } from "@fixtures/shared/ui/antdRange";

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

  // 提交中不能关闭弹窗。直接触发筛选或切换目标，验证异步返回只作用于对应会话。
  describe("InstallmentsPanel：剩余动作流加深", () => {
    it("首屏加载一次分期列表（刷新入口已收敛到订单页/操作后自动重载）", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      expect(installmentListFixture).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: /标记逾期/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^刷新$/ })).toBeNull();
    });

    it("收款完成后按当前日期筛选刷新，不回到提交时的旧筛选", async () => {
      let finish!: (value: Awaited<ReturnType<typeof installmentsApi.pay>>) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: /登记收款/ }));
      const modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalled());
      expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
      await act(async () => { await setAntdDateRange(document.body, ui, "2026-10-01", "2026-10-31"); });
      await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ trade_date_from: "2026-10-01", trade_date_to: "2026-10-31" })));
      await act(async () => finish({} as never));
      await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ trade_date_from: "2026-10-01", trade_date_to: "2026-10-31" })));
    });

    it("离开分期页面后收款完成，不触发隐藏页面请求", async () => {
      let finish!: (value: Awaited<ReturnType<typeof installmentsApi.pay>>) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      const view = renderLight(<InstallmentsPanel />, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: /登记收款/ }));
      const modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalled());
      view.rerender(<InstallmentsPanel active={false} />);
      vi.mocked(installmentsApi.page).mockClear();
      vi.mocked(installmentsApi.totals).mockClear();
      await act(async () => finish({} as never));
      expect(installmentsApi.page).not.toHaveBeenCalled();
      expect(installmentsApi.totals).not.toHaveBeenCalled();
      view.rerender(<InstallmentsPanel active />);
      await waitFor(() => expect(installmentsApi.page).toHaveBeenCalled());
    });

    it("上一笔收款完成时不关闭新合约的收款弹窗", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        { ...baseInstallment },
        { ...baseInstallment, id: 2, inst_no: "HS0002-INS01" },
      ]));
      let finish!: (value: Awaited<ReturnType<typeof installmentsApi.pay>>) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr")!;
      const second = screen.getByText("HS0002-INS01").closest("tr")!;
      await ui.click(within(first).getByRole("button", { name: /登记收款/ }));
      let modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalled());
      expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
      await ui.click(within(second).getByRole("button", { name: /登记收款/ }));
      modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "30");
      await act(async () => finish({} as never));
      expect(screen.getByRole("dialog", { name: /分期收款 · HS0002-INS01/ })).toBeVisible();
      expect(within(openModal("分期收款")).getByLabelText("本次实收")).toHaveValue("30");
      expect(successSpy).toHaveBeenCalledWith("HS0001-INS01：收款已登记");
    });

    it("同一收款弹窗切换合约时清除上一单的错误", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        { ...baseInstallment }, { ...baseInstallment, id: 2, inst_no: "HS0002-INS01" },
      ]));
      vi.mocked(installmentsApi.pay).mockRejectedValueOnce(new Error("上一单失败"));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr")!;
      const second = screen.getByText("HS0002-INS01").closest("tr")!;
      await ui.click(within(first).getByRole("button", { name: /登记收款/ }));
      const modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await within(modal).findByText(/上一单失败/);
      await ui.click(within(second).getByRole("button", { name: /登记收款/ }));
      expect(within(modal).queryByText(/上一单失败/)).not.toBeInTheDocument();
    });

    it("上一笔收款失败时不在新合约弹窗显示旧错误", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        { ...baseInstallment }, { ...baseInstallment, id: 2, inst_no: "HS0002-INS01" },
      ]));
      let fail!: (reason: Error) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr")!;
      const second = screen.getByText("HS0002-INS01").closest("tr")!;
      await ui.click(within(first).getByRole("button", { name: /登记收款/ }));
      const modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalled());
      expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
      await ui.click(within(second).getByRole("button", { name: /登记收款/ }));
      await ui.type(within(openModal("分期收款")).getByLabelText("本次实收"), "30");
      await act(async () => fail(new Error("旧合约收款失败")));
      expect(screen.getByRole("dialog", { name: /分期收款 · HS0002-INS01/ })).toBeVisible();
      expect(within(openModal("分期收款")).getByLabelText("本次实收")).toHaveValue("30");
      expect(within(openModal("分期收款")).queryByText(/旧合约收款失败/)).not.toBeInTheDocument();
      expect(errorSpy).toHaveBeenCalledWith("HS0001-INS01：旧合约收款失败");
    });

    it("旧合约收款进行中时新合约仍可登记收款", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        { ...baseInstallment }, { ...baseInstallment, id: 2, inst_no: "HS0002-INS01" },
      ]));
      let finish!: (value: never) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({} as never);
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr")!;
      const second = screen.getByText("HS0002-INS01").closest("tr")!;
      await ui.click(within(first).getByRole("button", { name: /登记收款/ }));
      let modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledTimes(1));
      expect(within(modal).getByLabelText("本次实收")).toBeDisabled();
      expect(within(modal).getByLabelText("收款日期")).toBeDisabled();
      expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
      await ui.click(within(second).getByRole("button", { name: /登记收款/ }));
      modal = openModal("分期收款");
      expect(within(modal).getByLabelText("本次实收")).toBeEnabled();
      await ui.type(within(modal).getByLabelText("本次实收"), "30");
      expect(within(modal).getByLabelText("本次实收")).toHaveValue("30");
      expect(within(modal).getByRole("button", { name: /确认收款/ })).not.toHaveClass("ant-btn-loading");
      await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledTimes(2));
      expect(installmentsApi.pay).toHaveBeenLastCalledWith(2, expect.objectContaining({ amount: "30" }), expect.any(String));
      await act(async () => finish({} as never));
    });

    it("收款失败原样重试沿用请求键，同合约重新发起收款清空错误并换键", async () => {
      const pay = vi.mocked(installmentsApi.pay);
      pay.mockRejectedValueOnce(new Error("收款失败"))
        .mockRejectedValueOnce(new Error("重试失败"))
        .mockResolvedValueOnce({} as never);
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const row = (await screen.findByText("HS0001-INS01", {}, { timeout: 10000 })).closest("tr")!;
      const open = within(row).getByRole("button", { name: /登记收款/ });
      await ui.click(open);
      const first = within(openModal("分期收款"));
      await ui.type(first.getByLabelText("本次实收"), "50");
      await ui.click(first.getByRole("button", { name: /确认收款/ }));
      await first.findByText(/收款失败/);
      await ui.click(first.getByRole("button", { name: /确认收款/ }));
      await first.findByText(/重试失败/);
      const key = pay.mock.calls[0][2];
      expect(key).toBeTruthy();
      expect(pay.mock.calls[1][2]).toBe(key);

      await ui.click(open);
      const next = within(openModal("分期收款"));
      expect(next.queryByText(/重试失败/)).toBeNull();
      await ui.type(next.getByLabelText("本次实收"), "30");
      await ui.click(next.getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(pay).toHaveBeenCalledTimes(3));
      expect(pay.mock.calls[2][1].amount).toBe("30");
      expect(pay.mock.calls[2][2]).toBeTruthy();
      expect(pay.mock.calls[2][2]).not.toBe(key);
    });

    it("收款提交失败 → Modal 内 InlineError 展示错误", async () => {
      vi.mocked(installmentsApi.pay).mockRejectedValueOnce(new Error("pay boom"));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: /登记收款/ })[0] as Element);
      const modal = openModal("分期收款");
      await ui.type(within(modal).getByLabelText("本次实收"), "50.00");
      await ui.click(within(modal).getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(within(modal).getByText(/pay boom/)).toBeInTheDocument());
      expect(vi.mocked(installmentsApi.pay)).toHaveBeenCalled();
    });

    it("P2-274：上一弹窗操作失败后，打开其它业务弹窗不残留旧错误", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...baseInstallment, status: "OVERDUE" }]));
      vi.mocked(installmentsApi.markDefault).mockRejectedValueOnce(new Error("default boom"));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      // 在「登记违约」弹窗触发失败，错误残留于共享 write.error
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(screen.getByRole("button", { name: /登记违约/ }));
      const defaultModal = openModal("登记违约");
      await ui.type(within(defaultModal).getByLabelText("违约原因"), "长期失联");
      await ui.click(within(defaultModal).getByRole("button", { name: /确认登记违约/ }));
      await waitFor(() => expect(within(defaultModal).getByText(/default boom/)).toBeInTheDocument());
      // 注：motion-stub 下弹窗关闭动画不会收尾，A 弹窗在测试中仍可见、遮罩仍在；
      // pointerEventsCheck 已在本文件的 userEvent 配置中关闭，因此仍可直接切换到另一个弹窗。
      // 打开任一业务弹窗应清空共享错误态（含从 A 弹窗切到 B 弹窗的场景）。
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(await screen.findByRole("button", { name: /提前结清/ }));
      const settleModal = openModal("提前结清");
      // 旧错误不应残留到新弹窗
      expect(within(settleModal).queryByText(/default boom/)).toBeNull();
    });
  });
});
