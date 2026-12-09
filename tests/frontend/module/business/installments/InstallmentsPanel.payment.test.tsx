import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import * as contractColumns from "@/business/installments/contractColumns";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { resolveMockOnce } from "@fixtures/mock-api";
import { installmentTotals } from "@fixtures/api-responses";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";
import { PendingInstallmentPayments } from "@/business/installments/PendingInstallmentPayments";
import { PendingInstallmentCancellations } from "@/business/installments/PendingInstallmentCancellations";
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

describe("InstallmentsPanel：动作与减免", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  it("待补退款填写金额和账户后完成取消", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSaved = vi.fn().mockResolvedValue(undefined);
    vi.mocked(installmentsApi.completePendingCancellation).mockResolvedValue({} as never);
    renderLight(<PendingInstallmentCancellations row={{ ...installments[0], display_status: "PENDING", available_actions: [], paid_amount: "50.00", pending_cancellations: [{ id: 44, scope: "INSTCANCEL", cancelled_on: "2026-10-12", refund_amount: null, refund_pool_id: null }] } as Installment} permission="order.event.post" onSaved={onSaved} />, { user: "admin" });
    await user.type(screen.getByRole("textbox", { name: "待补退款 44 的金额" }), "30");
    await user.click(screen.getByRole("combobox", { name: "待补退款 44 的账户" }));
    await user.click(await screen.findByText("收款账户乙", { selector: ".ant-select-item-option-content" }));
    await user.click(screen.getByRole("button", { name: "补齐并完成取消" }));
    await waitFor(() => expect(installmentsApi.completePendingCancellation).toHaveBeenCalledWith(1, 44, expect.objectContaining({ refund_amount: "30", refund_pool_id: 2 })));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("提前结清待关联使用结清表单并允许补账户", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSaved = vi.fn().mockResolvedValue(undefined);
    vi.mocked(installmentsApi.linkPendingPayment).mockResolvedValue({} as never);
    renderLight(<PendingInstallmentPayments row={{ ...installments[0], display_status: "PENDING", available_actions: [], pending_payments: [{ id: 43, amount: "200.00", paid_on: "2026-10-12", period_no: null, scope: "INSTSETTLE" }] } as Installment} permission="order.event.post" onSaved={onSaved} />, { user: "admin" });
    expect(screen.getByText(/提前结清/)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "待关联收款 43 的账户" }));
    await user.click(await screen.findByText("收款账户乙", { selector: ".ant-select-item-option-content" }));
    await user.click(screen.getByRole("button", { name: "关联并入账" }));
    await waitFor(() => expect(installmentsApi.linkPendingPayment).toHaveBeenCalledWith(1, 43, 2));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("待关联收款选择账户后才调用入账接口", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSaved = vi.fn().mockResolvedValue(undefined);
    vi.mocked(installmentsApi.linkPendingPayment).mockResolvedValue({} as never);
    renderLight(<PendingInstallmentPayments row={{ ...installments[0], display_status: "PENDING", available_actions: [], pending_payments: [{ id: 42, amount: "20.00", paid_on: "2026-10-12", period_no: 1 }] } as Installment} permission="order.event.post" onSaved={onSaved} />, { user: "admin" });
    const button = screen.getByRole("button", { name: "关联并入账" });
    expect(button).toBeDisabled();
    const select = screen.getByRole("combobox", { name: "待关联收款 42 的账户" });
    await user.click(select);
    await user.click(await screen.findByText("收款账户乙", { selector: ".ant-select-item-option-content" }));
    await user.click(button);
    await waitFor(() => expect(installmentsApi.linkPendingPayment).toHaveBeenCalledWith(1, 42, 2));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("补关联账户时可填写新触发的条件必填凭据", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSaved = vi.fn().mockResolvedValue(undefined);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 901, order_type_code: "INSTPAY", field_key: "receipt", label: "收款凭据", field_type: "TEXT", required: false, required_when: { field: "pool_id", op: "filled" }, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
    ] as never);
    vi.mocked(installmentsApi.linkPendingPayment).mockResolvedValue({} as never);
    renderLight(<PendingInstallmentPayments row={{ ...installments[0], display_status: "PENDING", available_actions: [], pending_payments: [{ id: 42, amount: "20.00", paid_on: "2026-10-12", period_no: 1 }] } as Installment} permission="order.event.post" onSaved={onSaved} />, { user: "admin" });
    await user.click(screen.getByRole("combobox", { name: "待关联收款 42 的账户" }));
    await user.click(await screen.findByText("收款账户乙", { selector: ".ant-select-item-option-content" }));
    const receipt = await screen.findByLabelText("收款凭据");
    await user.click(screen.getByRole("button", { name: "关联并入账" }));
    expect(installmentsApi.linkPendingPayment).not.toHaveBeenCalled();
    await user.type(receipt, "凭据A");
    await user.click(screen.getByRole("button", { name: "关联并入账" }));
    await waitFor(() => expect(installmentsApi.linkPendingPayment).toHaveBeenCalledWith(1, 42, 2, { receipt: "凭据A" }));
  });

  it("收款账户停用时提交待关联而不发送默认账户", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const success = vi.spyOn(message, "success").mockReturnValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTPAY" ? [
      { id: 991, order_type_code: scope, field_key: "pool_id", label: "收款账户", field_type: "SELECT", required: false, is_active: false, sort_order: 1, locked: false, is_custom: false },
    ] as never : []);
    vi.mocked(installmentsApi.pay).mockResolvedValue({ pending_payment_id: 42 } as never);
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    const button = screen.getAllByRole("button", { name: "登记收款" }).find((item) => !item.hasAttribute("disabled"))!;
    await user.click(button);
    const modal = await screen.findByRole("dialog", { name: /分期收款/ });
    await user.type(within(modal).getByLabelText("本次实收"), "20");
    await user.click(within(modal).getByRole("button", { name: "确认收款" }));
    await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledWith(1, expect.objectContaining({ amount: "20", pool_id: undefined }), expect.any(String)));
    await waitFor(() => expect(success).toHaveBeenCalledWith("已保存，待关联收款账户"));
    success.mockRestore();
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
    schedules: [],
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
    for (const mobile of [false, true]) {
      matchMedia.mockImplementation((query) => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
      const view = renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: role });
      let actions: HTMLElement;
      if (mobile) {
        await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
        actions = await screen.findByRole("dialog", { name: "合约详情" });
      } else {
        actions = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
      }
      for (const name of ["登记收款", "提前结清"]) {
        expect(Boolean(within(actions).queryByRole("button", { name }))).toBe(payment);
      }
      for (const name of ["换绑交付", "登记回收", "终止分期并退款", "登记违约"]) {
        expect(Boolean(within(actions).queryByRole("button", { name }))).toBe(manage);
      }
      view.unmount();
    }
    matchMedia.mockRestore();
  });

  it("PC 操作顺序变化后手机仍按操作类型分组", async () => {
    const original = contractColumns.buildContractColumns;
    vi.spyOn(contractColumns, "buildContractColumns").mockImplementation((deps) => {
      const result = original(deps);
      result.columns = result.columns.map((column) => {
        if (!("key" in column) || column.key !== "actions" || !("render" in column) || !column.render) return column;
        const render = column.render;
        return { ...column, render: (value, row, index) => {
          const result = render(value, row, index);
          if (!isValidElement<{ children?: ReactNode }>(result)) return result;
          return cloneElement(result, {}, Children.toArray(result.props.children).reverse());
        }};
      });
      return result;
    });
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    const normal = within(drawer).getByText("合约操作").parentElement as HTMLElement;
    const risk = within(drawer).getByText("违约与退款").parentElement as HTMLElement;
    for (const name of ["登记收款", "换绑交付", "登记回收", "提前结清"]) expect(within(normal).getByRole("button", { name })).toBeInTheDocument();
    for (const name of ["终止分期并退款", "登记违约"]) expect(within(risk).getByRole("button", { name })).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("手机只读角色查看合约时不显示空操作分区", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "viewer" });
    await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    expect(within(drawer).queryByText("合约操作")).not.toBeInTheDocument();
    expect(within(drawer).queryByText("违约与退款")).not.toBeInTheDocument();
  });

  it("手机只读角色查看期次时不显示空操作字段", async () => {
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
    expect(within(drawer).getByText("第 1 期")).toBeInTheDocument();
    expect(within(drawer).queryByText("操作")).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: "减免" })).not.toBeInTheDocument();
  });

  it("手机财务角色只显示有权限的收款操作分区", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "finance" });
    await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    expect(within(drawer).getByText("合约操作")).toBeVisible();
    expect(within(drawer).getByRole("button", { name: "登记收款" })).toBeVisible();
    expect(within(drawer).queryByText("违约与退款")).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: "换绑交付" })).not.toBeInTheDocument();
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
    expect(await screen.findByText("¥1,234,567.89")).toBeVisible();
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
          required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
        { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
          required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
      ] : []);
      resolveMockOnce(vi.mocked(installmentsApi.pay), { id: 1 });
      renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
      const payButton = screen.getAllByRole("button", { name: /登记收款/ })
        .find((button) => !(button as HTMLButtonElement).disabled) as Element;
      await ui.click(payButton);
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      await ui.type(within(modal).getByLabelText("本次实收"), "50");
      await ui.type(await within(modal).findByLabelText("收款凭据"), "凭据A");
      const optionalNumber = within(modal).getByLabelText("可选数字");
      await ui.type(optionalNumber, "17");
      await ui.clear(optionalNumber);
      const confirmPayment = within(modal).getByRole("button", { name: /确认收款/ });
      expect(confirmPayment.closest(".ant-modal-footer")).not.toBeNull();
      await ui.click(confirmPayment);
      await waitFor(() => expect(vi.mocked(installmentsApi.pay)).toHaveBeenCalledWith(1,
        expect.objectContaining({ form_extra: { receipt: "凭据A" } }), expect.any(String),
      ));
    });

    it("换绑交付提交选择的操作人", async () => {
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INSTDELIVER" ? [
        { id: 911, order_type_code: scope, field_key: "proof", label: "交付补充", field_type: "TEXT",
          required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "DELIVER" },
        { id: 912, order_type_code: scope, field_key: "finance_note", label: "交付财务说明", field_type: "TEXT",
          required: true, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "FINANCE" },
      ] : []);
      installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...installments[0], status: "SETTLED" }]));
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
      await ui.type(within(modal).getByLabelText("换绑凭证"), "交付完成");
      await ui.type(await within(modal).findByLabelText("交付补充"), "补充凭据");
      expect(modal.closest(".business-form-layout-2x5")).not.toBeNull();
      expect(within(modal).getAllByLabelText("交付补充")).toHaveLength(1);
      await ui.type(within(modal).getByLabelText("交付财务说明"), "已核对");
      await ui.click(within(modal).getByRole("button", { name: /确认交付/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.deliver)).toHaveBeenCalledWith(1,
        expect.objectContaining({ operator_user_ids: [1, 2], note: "交付完成",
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
      expect(screen.getByRole("button", { name: /登记回收/ })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /登记出售/ })).toBeNull();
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
      await ui.click(screen.getByRole("button", { name: /确认收款/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.pay)).toHaveBeenCalled());
      const [id, payload] = vi.mocked(installmentsApi.pay).mock.calls[0];
      expect(id).toBe(1);
      expect(payload.pool_id).toBe(1);
      expect(vi.mocked(installmentsApi.pay).mock.calls[0][2]).toEqual(expect.any(String));
      expect(payload.amount).toBe("50.00");
      expect(typeof payload.amount).toBe("string");
      expect(payload.paid_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("切换合约后旧收款完成时提示原合约且不关闭当前弹窗", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        installments[0], { ...installments[1], status: "ACTIVE", paid_amount: "0.00", remaining_receivable: "200.00" },
      ]));
      let finish!: (value: Awaited<ReturnType<typeof installmentsApi.pay>>) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      const success = vi.spyOn(message, "success");
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
      await ui.click(within(first).getByRole("button", { name: "登记收款" }));
      const firstModal = await screen.findByRole("dialog", { name: /分期收款 · HS0001-INS01/ });
      await ui.type(within(firstModal).getByLabelText("本次实收"), "50");
      await ui.click(within(firstModal).getByRole("button", { name: "确认收款" }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledTimes(1));
      await ui.click(within(firstModal).getByRole("button", { name: "Close" }));
      const second = (await screen.findByText("HS0002-INS01")).closest("tr") as HTMLElement;
      await ui.click(within(second).getByRole("button", { name: "登记收款" }));
      const secondModal = await screen.findByRole("dialog", { name: /分期收款 · HS0002-INS01/ });
      await act(async () => { finish({} as Awaited<ReturnType<typeof installmentsApi.pay>>); });
      expect(success).toHaveBeenCalledWith("HS0001-INS01：收款已登记");
      expect(secondModal).toBeVisible();
    });

    it("切换合约后旧收款失败时标明原合约", async () => {
      installmentListFixture.mockResolvedValue(withBackendActions([
        installments[0], { ...installments[1], status: "ACTIVE", paid_amount: "0.00", remaining_receivable: "200.00" },
      ]));
      let fail!: (reason: Error) => void;
      vi.mocked(installmentsApi.pay).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      const error = vi.spyOn(message, "error");
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const first = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
      await ui.click(within(first).getByRole("button", { name: "登记收款" }));
      const firstModal = await screen.findByRole("dialog", { name: /分期收款 · HS0001-INS01/ });
      await ui.type(within(firstModal).getByLabelText("本次实收"), "50");
      await ui.click(within(firstModal).getByRole("button", { name: "确认收款" }));
      await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledTimes(1));
      await ui.click(within(firstModal).getByRole("button", { name: "Close" }));
      const second = (await screen.findByText("HS0002-INS01")).closest("tr") as HTMLElement;
      await ui.click(within(second).getByRole("button", { name: "登记收款" }));
      const secondModal = await screen.findByRole("dialog", { name: /分期收款 · HS0002-INS01/ });
      await act(async () => { fail(new Error("连接失败")); });
      expect(error).toHaveBeenCalledWith("HS0001-INS01：连接失败");
      expect(secondModal).toBeVisible();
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
      await ui.type(within(modal).getByLabelText("换绑凭证"), "   ");
      await ui.click(within(modal).getByRole("button", { name: /确认交付/ }));
      expect(await within(modal).findByText("请填写换绑凭证")).toBeVisible();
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
      await ui.click(screen.getByRole("button", { name: /终止分期并退款/ }));
      const modal = document.querySelector(".ant-modal-content") as HTMLElement;
      expect(within(modal).getByLabelText("实际退款金额")).toBeInTheDocument();
      await ui.type(within(modal).getByLabelText("实际退款金额"), "50");
      await ui.click(within(modal).getByLabelText("退款账户"));
      await ui.click(await screen.findByText("默认账户"));
      await ui.type(within(modal).getByLabelText("取消原因"), "客户取消");
      await ui.click(within(modal).getByRole("button", { name: /确认退款并终止分期/ }));
      await waitFor(() => expect(vi.mocked(installmentsApi.cancel)).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ reason: "客户取消", refund_amount: "50", refund_pool_id: 1, cancelled_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }),
        expect.any(String),
      ));
      expect(successSpy).toHaveBeenCalledWith("退款已登记：¥50.00，账号已回到库存");
      successSpy.mockRestore();
    });

    it("viewer 无 order.event.post → 收款/交付入口全部不渲染", async () => {
      renderLight(<InstallmentsPanel />, { user: "viewer" });
      await screen.findByText("HS0001-INS01");
      expect(screen.queryByRole("button", { name: /登记收款/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /换绑交付/ })).toBeNull();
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
