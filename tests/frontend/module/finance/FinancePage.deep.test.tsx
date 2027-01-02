import * as overviewPools from "@/finance/overview/useOverviewPools";
import { today } from "@/shared/lib/format";
import { setupFinancePage, customReceipt, depositRows, deepDeposits as deposits, modalContent, pickSelect, ui } from "@fixtures/finance/financePageSetup";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { FinancePage } from "@/finance/FinancePage";
import { depositsApi } from "@/shared/api/deposits.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { transfersApi } from "@/shared/api/transfers.api";

setupFinancePage("deep");

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/deposits.api");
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
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;
vi.mock("@/shared/api/transfers.api");
vi.mock("@/shared/api/studioExpenses.api");

describe("FinancePage：资金写路径深覆盖", () => {
  it.each([0, 15])("划转按视口滚动条宽度 %i 选择容器，关闭后释放", async (width) => {
    const host = document.createElement("div");
    host.id = "funds-dialog-host";
    document.body.append(host);
    vi.stubGlobal("CSS", Object.assign(Object.create(window.CSS), { supports: () => true }));
    const peek = vi.spyOn(orderFormFieldsApi, "peekList").mockReturnValue([]);
    const renders = vi.spyOn(overviewPools, "useOverviewPools");
    const measured = new Set<Element>();
    const readWidth = Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth")!.get!;
    const widthRead = vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
      if (this.matches(".responsible-employee-select .ant-select-selection-search-mirror")) measured.add(this);
      return readWidth.call(this);
    });
    const size = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(window.innerWidth - width);
    try {
      renderLight(<FinancePage />, { user: "admin" });
      await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("FUNDTRANSFER", true));
      const trigger = await screen.findByRole("button", { name: /^划转$/ });
      await screen.findByRole("button", { name: "从经营主池划转" });
      renders.mockClear();
      await ui.click(trigger);
      const amount = await screen.findByLabelText("划转金额");
      expect(host.contains(amount)).toBe(width === 0);
      expect(measured.size).toBe(1);
      expect(renders).not.toHaveBeenCalled();
      await ui.keyboard("{Escape}");
      await waitFor(() => expect(amount).not.toBeInTheDocument());
      expect(host).toBeEmptyDOMElement();
    } finally {
      renders.mockRestore();
      peek.mockRestore();
      widthRead.mockRestore();
      size.mockRestore();
      vi.unstubAllGlobals();
      host.remove();
    }
  });

  it("资金账户划转展示并提交配置的自定义字段", async () => {
    customReceipt("FUNDTRANSFER");
    resolveMockOnce(vi.mocked(transfersApi.create), { transfer_id: "TRF-200" });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(await screen.findByRole("button", { name: /^划转$/ }));
    await screen.findByLabelText("划转金额");
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 1, /押金池/);
    const amount = within(modal).getByLabelText("划转金额");
    await ui.type(amount, "-100");
    await ui.click(within(modal).getByRole("button", { name: /确认划转/ }));
    expect(await screen.findByText("划转金额不能为负数")).toBeInTheDocument();
    expect(vi.mocked(transfersApi.create)).not.toHaveBeenCalled();
    await ui.clear(amount);
    await ui.type(amount, "100.00");
    const receipt = await within(modal).findByLabelText("自定义凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认划转/ }));
    expect(vi.mocked(transfersApi.create)).not.toHaveBeenCalled();
    await ui.type(receipt, "划转凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认划转/ }));
    await waitFor(() => expect(vi.mocked(transfersApi.create)).toHaveBeenCalledWith(
      expect.objectContaining({ source_pool_id: 1, target_pool_id: 2, amount: "100.00", occurred_on: today(), form_extra: { receipt: "划转凭据" } }), expect.any(String),
    ));
  });

  it("取消划转后重新打开不会带入上次的自定义字段", async () => {
    customReceipt("FUNDTRANSFER");
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(await screen.findByRole("button", { name: /^划转$/ }));
    await ui.type(await screen.findByLabelText("自定义凭据"), "上一笔");
    await ui.click(within(modalContent()).getByRole("button", { name: "Close" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await ui.click(await screen.findByRole("button", { name: /^划转$/ }));
    expect(await screen.findByLabelText("自定义凭据")).toHaveValue("");
  });

  it("新增押金提交配置的自定义字段", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "FUNDDEPOSIT" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "自定义凭据", field_type: "TEXT", required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "extra_note", label: "补充说明", field_type: "TEXT", required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "FINANCE" },
    ] : []);
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    await screen.findByLabelText("占用金额");
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("占用金额"), "100");
    await pickSelect(modal, 2, /CP0016 · 合作平台/);
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "押金凭据");
    expect(modal.closest(".business-form-layout-3x5")).not.toBeNull();
    await ui.click(within(modal).getByRole("button", { name: "确认占用" }));
    await waitFor(() => expect(vi.mocked(depositsApi.create)).toHaveBeenCalledWith(
      expect.objectContaining({ form_extra: { receipt: "押金凭据" } }), expect.any(String),
    ));
  });

  it("编辑押金回填自定义字段并保留其他操作的历史字段", async () => {
    customReceipt("FUNDDEPOSIT");
    vi.mocked(depositRows).mockResolvedValueOnce([{
      ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"],
      form_extra: { receipt: "原始凭据", old_action: "历史信息" },
    }] as never);
    resolveMockOnce(vi.mocked(depositsApi.update), { id: 11 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: /取\s*消/ })).not.toBeInTheDocument();
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const receipt = await screen.findByLabelText("自定义凭据");
    expect(receipt).toHaveValue("原始凭据");
    await ui.clear(receipt);
    await ui.type(receipt, "更新凭据");
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(depositsApi.update)).toHaveBeenCalledWith(11,
      expect.objectContaining({ form_extra: { receipt: "更新凭据", old_action: "历史信息" } }),
    ));
  });

  it.each([
    { id: 902, expected: "保留其他历史字段", history: { old_action: "历史信息" } },
    { id: 903, expected: "提交空对象", history: {} },
  ])("编辑押金时清空可选数字字段后$expected", async ({ id, history }) => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "FUNDDEPOSIT" ? [{
      id, order_type_code: scope, field_key: "optional_number", label: "可选数字",
      field_type: "NUMBER", required: false, is_active: true, sort_order: 1,
      locked: false, is_custom: true, section: "EXTRA",
    }] : []);
    vi.mocked(depositRows).mockResolvedValueOnce([{
      ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"],
      form_extra: { optional_number: 17, ...history },
    }] as never);
    resolveMockOnce(vi.mocked(depositsApi.update), { id: 11 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(within(screen.getByText("CP0016").closest("tr") as HTMLElement).getByRole("button", { name: "编辑" }));
    const optionalNumber = await screen.findByLabelText("可选数字");
    expect(optionalNumber).toHaveValue("17");
    await ui.clear(optionalNumber);
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(depositsApi.update)).toHaveBeenCalledWith(11,
      expect.objectContaining({ form_extra: history }),
    ));
  });

  it("押金释放提交配置的自定义字段", async () => {
    customReceipt("FUNDRELEASE");
    resolveMockOnce(vi.mocked(depositsApi.release), { id: 11 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /释\s*放/ }));
    const amount = await screen.findByLabelText("释放金额");
    const modal = modalContent();
    await ui.type(amount, "100.00");
    await ui.type(within(modal).getByLabelText("释放日期"), "2026-10-19");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "释放凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认释放/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.release)).toHaveBeenCalledWith(11,
      expect.objectContaining({ amount: "100.00", form_extra: { receipt: "释放凭据" } }), expect.any(String),
    ));
  });

  it("押金损失提交配置的自定义字段", async () => {
    customReceipt("FUNDLOSS");
    resolveMockOnce(vi.mocked(depositsApi.loss), { id: 91 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /登记损失/ }));
    const amount = await screen.findByLabelText("损失金额");
    const modal = modalContent();
    await ui.type(amount, "100");
    await ui.type(within(modal).getByLabelText("费用分类"), "违约损失");
    await ui.type(within(modal).getByLabelText("损失原因"), "未返还");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "损失凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认损失/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.loss)).toHaveBeenCalledWith(11,
      expect.objectContaining({ form_extra: { receipt: "损失凭据" } }), expect.any(String),
    ));
  });

});
