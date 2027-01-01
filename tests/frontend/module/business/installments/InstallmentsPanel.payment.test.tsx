import { installmentListFixture, withBackendActions } from "@fixtures/business/installments/installmentsPanelSetup";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";

import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/shared/api/api-responses";

describe("InstallmentsPanel：动作与减免", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  it("收款字段配置停用仍须提交资金账户", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTPAY" ? [
      { id: 991, order_type_code: scope, field_key: "pool_id", label: "收款账户", field_type: "SELECT", required: false, is_active: false, sort_order: 1, locked: false, is_custom: false },
    ] as never : []);
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    const button = screen.getAllByRole("button", { name: "登记收款" }).find((item) => !item.hasAttribute("disabled"))!;
    await user.click(button);
    const modal = await screen.findByRole("dialog", { name: /分期收款/ });
    await user.type(within(modal).getByLabelText("本次实收"), "20");
    await user.click(within(modal).getByRole("button", { name: "确认收款" }));
    await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledWith(1, expect.objectContaining({ amount: "20", pool_id: expect.any(Number) }), expect.any(String)));
  });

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
      remaining_receivable: "100.00",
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
    schedules: item.id === 1 ? [1, 2].map(period_no => ({
      id: period_no, installment_id: 1, period_no, due_on: `2026-12-0${period_no}`,
      due_amount: "50.00", received_amount: "0.00", status: "PENDING",
    })) : [],
    dispositions: [],
    operation_operators: [],
  }));

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.clearAllMocks();
    seedOrderFormFields();
    installmentListFixture.mockResolvedValue(withBackendActions(installments));
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([{ id: 10, order_no: "HS-2026-0010", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE" }], { limit: 500 }) as never);
  });

  it.each([
    ["admin", true, true], ["operator", true, true], ["finance", true, false],
    ["employee", false, false], ["auditor", false, false], ["viewer", false, false],
  ] as const)("%s 分期操作在手机和电脑遵循相同权限", async (role, payment, manage) => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia");
    try {
      for (const mobile of [false, true]) {
        matchMedia.mockImplementation((query) => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
        const view = renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: role });
        const paymentLabels = ["登记收款", "提前结清", "终止分期并退款"];
        const manageLabels = ["换绑交付", "登记回收", "登记违约"];
        if (mobile) {
          await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
          const drawer = await screen.findByRole("dialog", { name: "合约详情" });
          const trigger = within(drawer).queryByRole("button", { name: "操作" });
          expect(Boolean(trigger)).toBe(payment || manage);
          if (trigger) {
            await ui.click(trigger);
            const menu = within(await screen.findByRole("menu"));
            if (role === "admin") {
              expect(menu.getAllByRole("menuitem").map(item => item.textContent)).toEqual([
                "登记收款", "换绑交付", "登记回收", "提前结清", "终止分期并退款", "登记违约",
              ]);
              expect(menu.getByRole("separator").nextElementSibling).toHaveTextContent("终止分期并退款");
            }
            for (const name of paymentLabels) expect(Boolean(menu.queryByRole("menuitem", { name }))).toBe(payment);
            for (const name of manageLabels) expect(Boolean(menu.queryByRole("menuitem", { name }))).toBe(manage);
          }
        } else {
          const row = within((await screen.findByText("HS0001-INS01")).closest("tr")!);
          if (payment) await ui.click(row.getByRole("button", { name: "更多" }));
          for (const name of paymentLabels) {
            expect(Boolean((name === "登记收款" ? row : screen).queryByRole("button", { name }))).toBe(payment);
          }
          for (const name of manageLabels) expect(Boolean(screen.queryByRole("button", { name }))).toBe(manage);
        }
        view.unmount();
      }
    } finally {
      matchMedia.mockRestore();
    }
  });

  it("手机只读员工查看剩余应收和期次后返回分期列表", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], schedules: [{ id: 11, installment_id: 1, period_no: 1, due_on: "2026-12-10", due_amount: "50.00", received_amount: "0.00", status: "PENDING" }],
    }]));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "viewer" });
    await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    expect(within(drawer).getByText("第 2 期")).toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: "操作" })).not.toBeInTheDocument();
    expect(within(drawer).queryByText("操作")).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: "减免" })).not.toBeInTheDocument();
    expect(within(drawer).getByText("剩余应收")).toBeVisible();
    await ui.click(within(drawer).getByRole("button", { name: "返回分期与回款" }));
    expect(await screen.findByRole("button", { name: "HS0001-INS01" })).toBeVisible();
  });

  it("违约后收齐仅需确认追偿结清，不再选择收款账户", async () => {
    const [contract] = withBackendActions([{ ...installments[0], status: "DEFAULTED", remaining_receivable: "0.00" }]);
    installmentListFixture.mockResolvedValueOnce([{ ...contract, available_actions: ["settle_early"] }]);
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>);
    expect(await screen.findByText("待确认结清")).toBeVisible();
    await ui.click((await screen.findAllByRole("button", { name: "更多" }))[0]);
    await ui.click(await screen.findByRole("button", { name: "确认追偿结清" }));
    const modal = await screen.findByRole("dialog", { name: /确认追偿结清/ });
    expect(within(modal).queryByText(/资金账户|收款账户/)).not.toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: "确认追偿结清" }));
    await waitFor(() => expect(installmentsApi.settleEarly).toHaveBeenCalledWith(
      contract.id, expect.objectContaining({ confirm_recovery: true }), expect.any(String),
    ));
    const calls = vi.mocked(installmentsApi.settleEarly).mock.calls;
    expect(calls[calls.length - 1][1]).not.toHaveProperty("pool_id");
  });

  it("手机合约详情以金额格式展示大额剩余应收", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    installmentListFixture.mockResolvedValue(withBackendActions([
      { ...installments[0], remaining_receivable: "1234567.89" },
    ]));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    const row = await screen.findByRole("button", { name: "HS0001-INS01" });
    expect(row).toHaveAccessibleDescription(/剩余.*1,234,567\.89/);
    await ui.click(row);
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    expect(within(drawer).getByText("¥1,234,567.89")).toBeVisible();
  });

  describe("InstallmentsPanel：登记收款 / 换绑交付", () => {
    it("员工目录加载失败时可在收款弹窗内重试并保留已填金额", async () => {
      vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工目录不可用"));
      notifyReferenceDataChanged("employees");
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText(/员工目录加载失败/);
      await screen.findByText("HS0001-INS01");
      const payButton = screen.getAllByRole("button", { name: /登记收款/ })
        .find((button) => !(button as HTMLButtonElement).disabled) as Element;
      await ui.click(payButton);
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      const amount = within(modal).getByLabelText("本次实收");
      await ui.type(amount, "50");
      expect(within(modal).getByText(/员工目录加载失败/)).toBeInTheDocument();
      await ui.click(within(modal).getByRole("button", { name: "重新加载" }));
      await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
      expect(amount).toHaveValue("50");
      expect(within(modal).queryByText(/员工目录加载失败/)).not.toBeInTheDocument();
    });

    it("收款显示其他板块字段，清空可选数字后提交剩余凭据", async () => {
      const media = window.matchMedia("(max-width: 640px)");
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...media, media: query, matches: query.includes("(max-width: 640px)"),
      }));
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTPAY" ? [
        { id: 901, order_type_code: scope, field_key: "receipt", label: "收款凭据", field_type: "TEXT",
          required_when: { field: "period_no", op: "eq", values: ["2"] },
          required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
        { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
          required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
      ] : []);
      installmentListFixture.mockResolvedValue(withBackendActions([{
        ...installments[0], schedules: [{ id: 11, installment_id: 1, period_no: 1, due_on: "2026-12-10",
          due_amount: "50.00", received_amount: "0.00", status: "PENDING" }],
      }]));
      resolveMockOnce(vi.mocked(installmentsApi.pay), { id: 1 });
      renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
      const drawer = await screen.findByRole("dialog", { name: "合约详情" });
      await ui.click(within(drawer).getByRole("button", { name: "操作" }));
      await ui.click(await screen.findByRole("menuitem", { name: "登记收款" }));
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      const receipt = await within(modal).findByLabelText("收款凭据");
      expect(receipt).toBeRequired();
      await ui.type(receipt, "凭据A");
      const optionalNumber = within(modal).getByLabelText("可选数字");
      await ui.type(optionalNumber, "17");
      await ui.clear(optionalNumber);
      const confirmPayment = within(modal).getByRole("button", { name: /确认收款/ });
      expect(modal.querySelector(".ant-modal-footer")).toBeNull();
      expect(confirmPayment).toHaveClass("h5-form-submit");
      expect(optionalNumber.closest(".custom-field-section")).toContainElement(confirmPayment);
      await ui.click(confirmPayment);
      await waitFor(() => expect(vi.mocked(installmentsApi.pay)).toHaveBeenCalledWith(1,
        expect.objectContaining({ period_no: undefined, form_extra: { receipt: "凭据A" } }), expect.any(String),
      ));
    });

    it("换绑交付提交选择的操作人", async () => {
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTDELIVER" ? [
        { id: 910, order_type_code: scope, field_key: "note", label: "交付核验说明", field_type: "TEXT",
          required: true, is_active: true, sort_order: 0, locked: false, is_custom: false, section: "DELIVER" },
        { id: 911, order_type_code: scope, field_key: "proof", label: "交付补充", field_type: "TEXT",
          required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "DELIVER" },
        { id: 912, order_type_code: scope, field_key: "finance_note", label: "交付财务说明", field_type: "TEXT",
          required: true, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "FINANCE" },
      ] : []);
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...installments[0], status: "SETTLED", revision: "binding-v1" }]));
      vi.mocked(employeesApi.list).mockResolvedValue([
        { id: 1, username: "admin", display_name: "管理员", is_active: true },
        { id: 2, username: "helper", display_name: "协作人员", is_active: true },
      ]);
      resolveMockOnce(vi.mocked(installmentsApi.deliver), { id: 1 });
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getByRole("button", { name: /换绑交付/ }));
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
      await ui.click(within(modal).getByRole("combobox", { name: "操作人" }));
      await ui.click(await screen.findByText("协作人员", { selector: ".ant-select-item-option-content" }));
      await ui.type(within(modal).getByLabelText("交付核验说明"), "交付完成");
      const input = modal.querySelector<HTMLInputElement>('input[type="file"]')!;
      await ui.upload(input, [new File(["image"], "换绑.png", { type: "image/png" }),
        new File(["video"], "换绑.mp4", { type: "video/mp4" })]);
      await within(modal).findByRole("button", { name: "播放视频" }, { timeout: 10000 });
      await ui.type(await within(modal).findByLabelText("交付补充"), "补充凭据");
      expect(modal.closest(".business-form-layout-2x5")).not.toBeNull();
      expect(within(modal).getAllByLabelText("交付补充")).toHaveLength(1);
      await ui.type(within(modal).getByLabelText("交付财务说明"), "已核对");
      const pages = vi.mocked(installmentsApi.page).mock.calls.length;
      const totals = vi.mocked(installmentsApi.totals).mock.calls.length;
      await ui.click(within(modal).getByRole("button", { name: /确认交付/ }));
      await waitFor(() => expect(installmentsApi.page).toHaveBeenCalledTimes(pages + 1));
      expect(installmentsApi.totals).toHaveBeenCalledTimes(totals);
      await waitFor(() => expect(vi.mocked(installmentsApi.deliver)).toHaveBeenCalledWith(1,
        expect.objectContaining({ expected_revision: "binding-v1", operator_user_ids: [1, 2], note: "交付完成",
          proof_files: [expect.stringMatching(/^data:image\/png;base64,/), expect.stringMatching(/^data:video\/mp4;base64,/)],
          form_extra: { proof: "补充凭据", finance_note: "已核对" } }),
        expect.any(String),
      ));
    });

    it("已有回收和转售记录时禁用重复处置", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([
        {
          ...installments[0],
          status: "OVERDUE",
          dispositions: [
            { id: 1, installment_id: 1, account_id: 2, action: "RECOVER", occurred_on: "2026-10-12", note: "回收" },
            { id: 2, installment_id: 1, account_id: 2, action: "RESELL", occurred_on: "2026-10-13", note: "转售" },
          ],
        },
      ]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      expect(screen.getByRole("button", { name: /登记回收/ })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /登记出售/ })).toBeNull();
    });

    it("按到期日自动选期，切换期次按本期与合约余额的较小值复核金额", async () => {
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTPAY" ? [
        { id: 901, order_type_code: scope, field_key: "receipt", label: "收款凭据", field_type: "TEXT",
          required_when: { field: "period_no", op: "eq", values: ["3"] },
          required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      ] : []);
      const schedules = [0, 1, 2].map(period_no => ({
        id: period_no + 1, installment_id: 1, period_no, due_on: period_no === 2 ? "2026-12-01" : "2026-12-02",
        due_amount: "100.00", received_amount: "0.00", waived_amount: ["100.00", "0.00", "80.01"][period_no], status: "PENDING",
      }));
      installmentListFixture.mockResolvedValue(withBackendActions([{ ...installments[0], schedules, remaining_receivable: "70.25" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: "登记收款" }));
      const modal = within(await screen.findByRole("dialog", { name: /分期收款/ }));
      expect(await modal.findByText("本次收第 3 期，最多可收 ¥19.99")).toBeVisible();
      expect(modal.getByLabelText("收款凭据")).toBeRequired();
      const amount = modal.getByLabelText("本次实收");
      await ui.type(amount, "20");
      expect(await modal.findByText("本次实收不能超过 ¥19.99")).toBeVisible();
      await ui.click(modal.getByRole("combobox", { name: /期次/ }));
      expect(screen.queryByText(/^第 1 期（首付） · /)).toBeNull();
      await ui.click(await screen.findByText("第 2 期 · 2026-12-02 · 剩余 ¥100.00"));
      expect(await modal.findByText("本次收第 2 期，最多可收 ¥70.25")).toBeVisible();
      expect(modal.getByLabelText("收款凭据")).not.toBeRequired();
      await waitFor(() => expect(modal.queryByText("本次实收不能超过 ¥19.99")).toBeNull());
      await ui.clear(amount);
      await ui.type(amount, "70.26");
      expect(await modal.findByText("本次实收不能超过 ¥70.25")).toBeVisible();
      await ui.click(modal.getByRole("button", { name: "确认收款" }));
      expect(installmentsApi.pay).not.toHaveBeenCalled();
    });

    it("分期收款金额为零时显示提示并阻止请求", async () => {
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "登记收款" }).find((button) => !(button as HTMLButtonElement).disabled)!);
      const modal = await screen.findByRole("dialog", { name: /分期收款/ });
      await ui.type(within(modal).getByLabelText("本次实收"), "0.00");
      await ui.click(within(modal).getByRole("button", { name: "确认收款" }));
      expect(await within(modal).findByText("本次实收必须大于 0")).toBeVisible();
      expect(installmentsApi.pay).not.toHaveBeenCalled();
    });

    it("登记收款提交后回传金额字符串与收款日期", async () => {
      resolveMockOnce(vi.mocked(installmentsApi.pay), { id: 1 });
      vi.mocked(employeesApi.list).mockResolvedValue([{ id: 8, username: "finance", display_name: "财务同事", is_active: true }]);
      renderLight(<InstallmentsPanel />, { user: "finance" });
      await screen.findByText("HS0001-INS01");
      // 列表按最新合约在前，首个「登记收款」可能是 DELIVERED 禁用态 → 点击可用的那个
      const payButton = screen
        .getAllByRole("button", { name: /登记收款/ })
        .find((b) => !(b as HTMLButtonElement).disabled) as Element;
      await ui.click(payButton);
      await waitFor(() =>
        expect(document.querySelectorAll(".ant-modal-content").length).toBeGreaterThan(0),
      );
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await ui.type(within(modal).getByLabelText("本次实收"), "50.00");
      await ui.upload(modal.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["image"], "收款.png", { type: "image/png" }));
      await within(modal).findByAltText("查看收款.png");
      await ui.click(screen.getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.pay)).toHaveBeenCalled());
      const [id, payload] = vi.mocked(installmentsApi.pay).mock.calls[0];
      expect(id).toBe(1);
      expect(payload.pool_id).toBe(1);
      expect(payload.proof_images).toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);
      expect(vi.mocked(installmentsApi.pay).mock.calls[0][2]).toEqual(expect.any(String));
      expect(payload.amount).toBe("50.00");
      expect(typeof payload.amount).toBe("string");
      expect(payload.paid_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("换绑交付：SETTLED 合约可打开弹窗，必填缺失时不提交", async () => {
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...installments[0], status: "SETTLED" }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: /换绑交付/ })[0] as Element);
      await waitFor(() =>
        expect(document.querySelectorAll(".ant-modal-content").length).toBeGreaterThan(0),
      );
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await ui.click(within(modal).getByRole("button", { name: /确认交付/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.deliver)).not.toHaveBeenCalled());
      await ui.type(within(modal).getByLabelText("换绑说明"), "已完成换绑");
      await ui.click(within(modal).getByRole("button", { name: /确认交付/ }));
      expect(await within(modal).findByText("请上传换绑凭证")).toBeVisible();
      expect(vi.mocked(installmentsApi.deliver)).not.toHaveBeenCalled();
    });

    it("交付前可以登记退款并终止分期", async () => {
      const successSpy = vi.spyOn(message, "success");
      installmentListFixture.mockResolvedValueOnce(withBackendActions([
        { ...installments[0], status: "ACTIVE" },
      ]));
      vi.mocked(installmentsApi.cancel).mockResolvedValueOnce({
        installment: withBackendActions([{ ...installments[0], status: "CANCELLED" }])[0],
        order_status: "CANCELLED",
        account_status: "WAITING",
        refund_amount: "50.00",
      });
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await screen.findByText("HS0001-INS01");
      await ui.click(screen.getAllByRole("button", { name: "更多" })[0]);
      await ui.click(screen.getByRole("button", { name: /终止分期并退款/ }));
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      expect(within(modal).getByLabelText("实际退款金额")).toBeInTheDocument();
      await ui.type(within(modal).getByLabelText("实际退款金额"), "50");
      await ui.click(within(modal).getByLabelText("退款账户"));
      await ui.click(await screen.findByText("默认账户"));
      await ui.upload(modal.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["refund"], "退款.png", { type: "image/png" }));
      await within(modal).findByAltText("查看退款.png");
      await ui.type(within(modal).getByLabelText("取消原因"), "客户取消");
      await ui.click(within(modal).getByRole("button", { name: "确认退款 ¥50.00 并终止分期" }));
      await waitFor(() => expect(vi.mocked(installmentsApi.cancel)).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ reason: "客户取消", proof_images: [expect.stringMatching(/^data:image\/png;base64,/)], refund_amount: "50", refund_pool_id: 1, cancelled_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("退款已登记：¥50.00，账号已回到库存");
      successSpy.mockRestore();
    });

    it("后端不可达 → 错误条落地", async () => {
      installmentListFixture.mockRejectedValueOnce({ isAxiosError: true, message: "Network Error" });
      renderLight(<InstallmentsPanel />, { user: "admin" });
      await waitFor(() => expect(document.querySelector(".ant-alert")).toBeTruthy());
    });
  });
});

// —— 原 InstallmentsPanel.flows.test.tsx ——
// 原 .flows 文件；同上。
// 三个文件都是同一页 + 同一份 catalog automock，拆开只让 jsdom+antd 启动重复付费。
