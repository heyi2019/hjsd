import { AccountCheckPanel } from "@/finance/reconciliation/AccountCheckPanel";
import { cashflowPage } from "@fixtures/shared/api/api-responses";
import { transfersApi } from "@/shared/api/transfers.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { cashflows, setupFinancePage, customReceipt, modalContent, pickSelect, reconciliationRows, ui } from "@fixtures/finance/financePageSetup";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import * as sessionState from "@/shared/state/session";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { FinancePage } from "@/finance/FinancePage";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { today } from "@/shared/lib/format";

setupFinancePage("deep");

vi.mock("@/shared/api/attachments.api", () => ({ attachmentsApi: { proofs: async () => [] } }));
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

function disableReasonField() {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "FUNDRECON" ? [{
    id: 60, order_type_code: scope, field_key: "reason", label: "对账差异说明", field_type: "TEXT",
    required: false, is_active: false, sort_order: 60, locked: false, is_custom: false, section: "FINANCE",
  }] : []);
}

const reasonError = {
  isAxiosError: true, response: { status: 422, data: {
    code: "VALIDATION_ERROR", message: "存在差异时必须填写差异原因", details: { field: "reason" },
  } },
};

describe("FinancePage：资金对账深覆盖", () => {
  it.each(["create", "calibrate", "resolve"])("对账专岗单独授权 %s 可选操作人并完成提交", async action => {
    const useSession = sessionState.useSession;
    const session = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
      ...useSession(), can: code => ["reconciliation.read", `reconciliation.${action}`].includes(code),
    }));
    onTestFinished(() => session.mockRestore());
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "100.00" });
    if (action !== "resolve") vi.mocked(reconciliationsApi.create).mockResolvedValueOnce({ auto_matched: true } as never);
    if (action === "resolve") vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 21, pool_id: 1, account_label: "经营主池", reconciled_on: today(), status: "OPEN",
      system_balance: "100.00", statement_balance: "90.00", difference: "-10.00",
    }]);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const open = await screen.findByRole("button", { name: action === "resolve" ? /^核\s*销$/ : action === "create" ? "新增对账" : "校准余额" }, { timeout: 10000 });
    await waitFor(() => expect(open).toBeEnabled());
    await ui.click(open);
    const modal = within(await screen.findByRole("dialog"));
    await waitFor(() => expect(modal.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    if (action === "resolve") {
      await ui.type(modal.getByLabelText("处理说明"), "已核对");
      await ui.click(modal.getByRole("button", { name: "确认核销" }));
      await waitFor(() => expect(reconciliationsApi.resolve).toHaveBeenCalledWith(21, "已核对", [1], undefined));
    } else {
      await pickSelect(modalContent(), 0, /经营主池/);
      await ui.type(modal.getByLabelText("账面余额"), action === "create" ? "100" : "90");
      if (action === "calibrate") {
        await ui.type(modal.getByLabelText("差异原因"), "已盘点");
        await ui.click(await modal.findByLabelText("以此余额校准"));
      }
      await ui.click(modal.getByRole("button", { name: action === "create" ? "提交对账" : "确认校准余额" }));
      await waitFor(() => expect(reconciliationsApi.create).toHaveBeenCalledWith(expect.objectContaining({
        pool_id: 1, operator_user_ids: [1], ...(action === "calibrate" ? { adjust_balance: true } : {}),
      })));
    }
  });

  it("从审计原记录进入对账账龄时只查询原记录", async () => {
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ record_id, limit, offset }) => ({
      limit, offset, open_difference: "10.00", aging: [{ age: 0, count: 1, amount: "10.00" }],
      totals: { open: 1, matched: 0, resolved: 0, calibrated: 0 }, total: 1,
      items: [{ id: record_id ?? 35, pool_id: 1, account_label: "经营主池", reconciled_on: today(), status: "OPEN",
        registration_reason: record_id === 34 ? "原单差异" : "其他记录差异",
        system_balance: "100.00", statement_balance: "90.00", difference: "-10.00" }],
    }));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=reconciliations&record_id=34"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    const chart = await screen.findByRole("region", { name: "未核销差异账龄" }, { timeout: 10000 });
    await ui.click(within(chart).getByRole("button", { name: /0–7 天/ }));
    const modal = within(await screen.findByRole("dialog"));
    expect(await modal.findByText("原单差异")).toBeVisible();
    expect(modal.queryByText("其他记录差异")).toBeNull();
  });

  it("账龄明细直接核销后保留原页，校准清空末页后回退", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, pool_id: 1, account_label: "经营主池", reconciled_on: today(), status: "OPEN",
      system_balance: "100.00", statement_balance: "90.00", difference: "-10.00",
      operator: "财务甲", registration_reason: "盘差" + (i + 1),
    }));
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ limit, offset }) => ({
      items: rows.slice(offset, offset + limit), total: rows.length, limit, offset,
      totals: { open: rows.length, matched: 0, resolved: 0, calibrated: 0 },
      open_difference: String(rows.length * 10),
      aging: [{ age: 2, count: rows.length, amount: String(rows.length * 10) }],
    }));
    vi.mocked(reconciliationsApi.resolve).mockImplementationOnce(async () => rows.splice(10, 1)[0]);
    vi.mocked(reconciliationsApi.calibrationPreview).mockResolvedValueOnce({
      current_balance: "100.00", projected_balance: "90.00", statement_balance: "90.00",
    });
    vi.mocked(reconciliationsApi.calibrate).mockImplementationOnce(async () => rows.pop()!);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const bucket = await screen.findByRole("button", { name: /31–60 天/ }, { timeout: 10000 });
    expect(bucket).toHaveTextContent("100%");
    expect(bucket).toHaveAttribute("data-overdue", "true");
    await ui.click(bucket);
    const details = async () => within(await screen.findByRole("dialog", { name: "31–60 天未核销记录" }, { timeout: 10000 }));
    const first = await details();
    await ui.click(await first.findByTitle("2"));
    const row = within((await first.findByText("盘差11")).closest("tr")!);
    expect(row.getByText("财务甲")).toBeVisible();
    expect(row.getByText("-10.00")).toHaveClass("ui-money--expense");
    await ui.click(row.getByRole("button", { name: /^核\s*销$/ }));
    const resolve = within(await screen.findByRole("dialog", { name: "核销对账差异" }));
    await ui.type(await resolve.findByLabelText("处理说明"), "已复核");
    await ui.click(resolve.getByRole("button", { name: "确认核销" }));
    const second = await details();
    expect(await second.findByText("盘差12")).toBeVisible();
    expect(second.queryByText("盘差11")).toBeNull();
    await ui.click(second.getByRole("button", { name: "转为校准" }));
    const convert = within(await screen.findByRole("dialog", { name: "对账差异转为校准" }));
    await ui.click(await convert.findByRole("button", { name: "确认转为校准" }));
    const remaining = await details();
    expect(await remaining.findByText("盘差1")).toBeVisible();
    expect(remaining.queryByText("盘差12")).toBeNull();
    expect(reconciliationsApi.page).toHaveBeenCalledWith(expect.objectContaining({ age: 2, offset: 10 }));
  });

  it("没有未核销记录时收起 PC 账龄图", async () => {
    vi.mocked(reconciliationsApi.page).mockResolvedValue({
      items: [], total: 0, limit: 10, offset: 0, open_difference: "0.00",
      totals: { open: 0, matched: 0, resolved: 0, calibrated: 0 },
      aging: [{ age: 0, count: 0, amount: "0.00" }],
    });
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    expect(await screen.findByRole("group", { name: "当前范围未核销摘要" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "未核销差异账龄" })).toBeNull();
  });

  it("未核销差异转为校准先预览，过期后重新确认并保留后续收支", async () => {
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 72, pool_id: 1, account_label: "经营主池", reconciled_on: today(), status: "OPEN",
      system_balance: "10000.00", statement_balance: "9950.00", difference: "-50.00", reason: "实盘少50",
    }]);
    const before = { current_balance: "10020.00", projected_balance: "9970.00", statement_balance: "9950.00" };
    const fresh = { ...before, current_balance: "10021.00", projected_balance: "9972.00" };
    vi.mocked(reconciliationsApi.calibrationPreview).mockResolvedValueOnce(before).mockResolvedValueOnce(fresh);
    const submit = vi.mocked(reconciliationsApi.calibrate).mockRejectedValueOnce({
      isAxiosError: true, response: { status: 422, data: { code: "VALIDATION_ERROR", message: "余额已变化，请重新预览后确认" } },
    }).mockResolvedValueOnce({} as never);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const open = await screen.findByRole("button", { name: "转为校准" });
    await waitFor(() => expect(open).toBeEnabled());
    await ui.click(open);
    const modal = within(await screen.findByRole("dialog", { name: "对账差异转为校准" }));
    expect(await modal.findByText("9,970.00")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
    await ui.click(modal.getByRole("button", { name: "确认转为校准" }));
    expect(await modal.findByText("余额已变化，请重新预览后确认")).toBeVisible();
    expect(submit).toHaveBeenCalledWith(72, before);
    await ui.click(modal.getByRole("button", { name: "重新预览" }));
    expect(await modal.findByText("9,972.00")).toBeVisible();
    expect(modal.getByText("-49.00")).toHaveClass("ui-money--expense");
    expect(modal.getByText("-50.00")).toBeVisible();
    expect(submit).toHaveBeenCalledTimes(1);
    await ui.click(modal.getByRole("button", { name: "确认转为校准" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(submit).toHaveBeenLastCalledWith(72, fresh);
    expect(reconciliationsApi.resolve).not.toHaveBeenCalled();
    expect(reconciliationsApi.create).not.toHaveBeenCalled();
  });

  it("更正已校准余额展示历次原因、按分预览并携带最新版本", async () => {
    vi.mocked(reconciliationRows).mockResolvedValue([{
      id: 71, pool_id: 1, account_label: "经营主池", reconciled_on: today(), status: "RESOLVED",
      adjust_balance: true, system_balance: "10000.00", statement_balance: "9900.00", difference: "-100.00",
      effective_balance: "9950.00", effective_difference: "-50.00", reason: "初次实盘",
      corrections: [{ id: 81, statement_balance: "9950.00", operator: "管理员", created_at: today(), reason: "上次更正" }],
    }]);
    const correct = vi.mocked(reconciliationsApi.correct).mockResolvedValueOnce({} as never);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    await ui.click(await screen.findByText(/更正记录/));
    expect(screen.getByText(/上次更正/)).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: "更正余额" }));
    const modal = within(await screen.findByRole("dialog", { name: "更正校准余额" }));
    const input = modal.getByLabelText("正确余额");
    await ui.type(input, "9950");
    const submit = modal.getByRole("button", { name: "确认更正" });
    expect(submit).toBeDisabled();
    await ui.clear(input);
    await ui.type(input, "9980.01");
    expect(await modal.findByText("30.01")).toHaveClass("ui-money--income");
    await ui.click(submit);
    expect(await modal.findByText("请填写更正原因")).toBeVisible();
    expect(correct).not.toHaveBeenCalled();
    await ui.type(modal.getByLabelText("更正原因"), "复核笔误");
    await ui.click(submit);
    await waitFor(() => expect(correct).toHaveBeenCalledWith(71, {
      expected_correction_id: 81, statement_balance: "9980.01", reason: "复核笔误",
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("从账户核对查看记录清除旧状态，支持切换统计卡、重置和返回原账户", async () => {
    const scroll = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
    onTestFinished(() => {
      if (previous) Object.defineProperty(Element.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    reconciliationRows.mockResolvedValue([]);
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValue({
      start: today(), as_of: today(), end: today(), items: [{
        pool_name: "经营主池", pool_id: 1, opening: "0", inflow: "0", outflow: "0", transfer_in: "0",
        transfer_out: "0", adjustment: "0", calculated_balance: "0", system_balance: "0",
        difference: "0", flow_count: 0, matched: true, invalid_transfer_flows: [],
      }],
    });
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const card = await screen.findByRole("button", { name: /未核销/, pressed: false });
    await ui.click(card);
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("没有符合条件的记录")).toBeVisible();
    await ui.click(card);
    expect(card).toHaveAttribute("aria-pressed", "false");
    await ui.click(card);
    await ui.click(await screen.findByText("账内一致"));
    const link = await screen.findByRole("button", { name: "查看此账户对账记录" });
    await ui.click(link);
    await waitFor(() => expect(reconciliationsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({
      pool_id: 1, start: today(), end: today(), state: undefined, offset: 0,
    })));
    expect(card).toHaveAttribute("aria-pressed", "false");
    await ui.click(card);
    await ui.click(screen.getByRole("button", { name: "重置" }));
    expect(await screen.findByText("暂无对账记录")).toBeVisible();
    expect(reconciliationsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({
      pool_id: undefined, start: undefined, end: undefined, state: undefined, offset: 0,
    }));
    await ui.click(screen.getByRole("button", { name: "返回账户核对" }));
    expect(scroll).toHaveBeenLastCalledWith({ block: "center" });
    expect(link).toHaveFocus();
  });

  it("账户核对按异常优先，补录后重查并保留搜索、状态和展开账户", async () => {
    const row = {
      pool_name: "经营主池", pool_id: 1, opening: "0", inflow: "1", outflow: "2", transfer_in: "0",
      transfer_out: "1", adjustment: "0", calculated_balance: "-2", system_balance: "-2",
      difference: "0", flow_count: 3, matched: false, invalid_transfer_flows: ["ZC00001"],
    };
    const ok = { ...row, matched: true, invalid_transfer_flows: [] };
    const other = { ...ok, pool_id: 2, pool_name: "押金池" };
    const period = { start: today(), as_of: today(), end: today() };
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValueOnce({ ...period, items: [other, row] })
      .mockResolvedValue({ ...period, items: [other, ok] });
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[0], pool_id: 1,
      flow_no: "ZC00001", source_type: "TRANSFER", source_id: "TRF-01", category: "TRANSFER",
      accounting_attribute: "INTERNAL_TRANSFER", transfer_pair_state: "missing" }]));
    vi.mocked(transfersApi.repair).mockResolvedValueOnce({ transfer_id: "TRF-01" } as never);
    const refresh = vi.fn();
    renderLight(<AccountCheckPanel active onTransferRepaired={refresh} />, { user: "admin" });
    const name = await screen.findByText("经营主池");
    expect(name.compareDocumentPosition(screen.getByText("押金池")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("需核查 1")).toBeVisible();
    await ui.click(name);
    await ui.type(screen.getByLabelText("核对账户搜索"), "经营");
    expect(screen.queryByText("押金池")).toBeNull();
    await pickSelect(document.body, 0, /需核查/);
    await ui.click(screen.getByRole("button", { name: "复制流水号" }));
    expect(await navigator.clipboard.readText()).toBe("ZC00001");
    await ui.click(screen.getByText("ZC00001"));
    await ui.click(await screen.findByRole("button", { name: "补录对端流水" }));
    const modal = await screen.findByRole("dialog", { name: "补录对端流水" }, { timeout: 10000 });
    await ui.click(await within(modal).findByRole("combobox", { name: "对方账户" }));
    await ui.click(await screen.findByTitle(/押金池/));
    await ui.type(within(modal).getByLabelText("补录原因"), "已核实");
    await ui.click(within(modal).getByRole("button", { name: "确认补录" }));
    expect(await screen.findByText("没有符合条件的账户")).toBeVisible();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(reconciliationsApi.internalCheck).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("核对账户搜索")).toHaveValue("经营");
    await pickSelect(document.body, 0, /账内一致/);
    expect(await screen.findByText("期初余额")).toBeVisible();
    expect(screen.queryByText("ZC00001")).toBeNull();
  });

  it("账户自动核对标记异常划转，余额校准须确认当前差额", async () => {
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValue({
      start: today(), as_of: today(), end: today(), items: [{
        pool_name: "经营主池", pool_id: 1, opening: "10001", inflow: "0", outflow: "0", transfer_in: "0",
        transfer_out: "1", adjustment: "0", calculated_balance: "10000", system_balance: "10000",
        difference: "0", flow_count: 1, matched: false, invalid_transfer_flows: ["ZC00001"],
      }],
    });
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "10000.00" });
    const create = vi.mocked(reconciliationsApi.create).mockResolvedValueOnce({ adjust_balance: true } as never);
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    await ui.click(await screen.findByText("需核查"));
    expect(reconciliationsApi.internalCheck).toHaveBeenCalledTimes(1);
    const warning = await screen.findByText(/划转配对异常：/);
    expect(warning).toHaveTextContent("划转配对异常：ZC00001");
    const open = await screen.findByRole("button", { name: /新增对账/ });
    await waitFor(() => expect(open).toBeEnabled());
    await ui.click(open);
    const dialog = await screen.findByRole("dialog", { name: "新增资金对账" });
    const modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    const statement = modal.getByLabelText("账面余额");
    await ui.type(statement, "995");
    await ui.click(await modal.findByLabelText("以此余额校准"));
    await ui.type(statement, "0");
    expect(modal.getByLabelText("以此余额校准")).not.toBeChecked();
    expect(await modal.findByText("-50.00")).toBeInTheDocument();
    await ui.type(modal.getByLabelText("差异原因"), "实盘差额");
    await ui.click(modal.getByLabelText("以此余额校准"));
    expect(modal.getByText("变化金额").closest("dl")).toHaveTextContent("校准前余额10,000.00校准后余额9,950.00变化金额-50.00");
    await ui.click(modal.getByRole("button", { name: "确认校准余额" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      pool_id: 1, statement_balance: "9950", expected_system_balance: "10000.00", adjust_balance: true,
    })));
  });

  it("旧字段配置仍显示统一的资金账户名称", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "FUNDRECON" ? [{
      id: 61, order_type_code: scope, field_key: "pool_id", label: "资金池", field_type: "SELECT",
      required: true, is_active: true, sort_order: 1, locked: false, is_custom: false, section: "FINANCE",
    }] : []);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    expect(within(modalContent()).getByText("资金账户", { selector: "label" })).toBeInTheDocument();
  });

  it("选择资金池后显示余额，并按分计算实际余额的差异", async () => {
    Object.assign(reconciliationsApi, { preview: vi.fn().mockResolvedValue({ system_balance: "800.10" }) });
    disableReasonField();
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    expect(await within(modal).findByText("800.10")).toBeInTheDocument();
    const statement = within(modal).getByLabelText("账面余额");
    await ui.type(statement, "800.10");
    expect(await within(modal).findByText("0.00")).toBeInTheDocument();
    expect(within(modal).getByText("已对平")).toBeVisible();
    expect(within(modal).queryByLabelText("对账差异说明")).toBeNull();
    await ui.clear(statement);
    await ui.type(statement, "800.30");
    expect(await within(modal).findByText("0.20")).toBeInTheDocument();
    expect(within(modal).getByText("待处理")).toBeVisible();
    expect(within(modal).getByLabelText("对账差异说明")).toBeEnabled();
  });

  it("切换资金池后，较晚返回的旧余额不能覆盖当前余额", async () => {
    let finishOld!: (value: { system_balance: string }) => void;
    const old = new Promise<{ system_balance: string }>((resolve) => { finishOld = resolve; });
    Object.assign(reconciliationsApi, { preview: vi.fn().mockImplementation((id: number) => id === 1 ? old : Promise.resolve({ system_balance: "200.00" })) });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await pickSelect(modal, 0, /押金池/);
    expect(await within(modal).findByText("200.00")).toBeInTheDocument();
    await act(async () => finishOld({ system_balance: "800.00" }));
    expect(within(modal).queryByText("800.00")).not.toBeInTheDocument();
    expect(within(modal).getByText("200.00")).toBeInTheDocument();
  });

  it("系统余额格式异常时不计算差异，重试后恢复", async () => {
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "无效余额" });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("账面余额"), "25");
    expect(await within(modal).findByText("系统余额加载失败")).toBeVisible();
    expect(within(modal).getByRole("button", { name: /提交对账/ })).toBeDisabled();
    expect(within(modal).queryByText("无效余额")).not.toBeInTheDocument();
    expect(modal.querySelector(".reconciliation-modal__difference strong")).toHaveTextContent("—");
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "20.00" });
    await ui.click(within(modal).getByRole("button", { name: "重试" }));
    expect(await within(modal).findByText("5.00")).toBeVisible();
  });

  it("系统余额加载失败后可重试并显示余额", async () => {
    disableReasonField();
    vi.mocked(reconciliationsApi.preview)
      .mockResolvedValueOnce({ system_balance: "25.00" })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ system_balance: "29.00" })
      .mockResolvedValueOnce({ system_balance: "25.00" });
    vi.mocked(reconciliationsApi.create).mockRejectedValueOnce(reasonError);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    expect(await within(modal).findByText("25.00")).toBeInTheDocument();
    await ui.type(within(modal).getByLabelText("账面余额"), "25");
    await ui.click(within(modal).getByRole("button", { name: /提交对账/ }));
    const retry = await within(modal).findByRole("button", { name: "重试" });
    expect(await within(modal).findByText("存在差异时必须填写差异原因")).toBeInTheDocument();
    await ui.type(within(modal).getByLabelText("对账差异说明"), "待核实");
    await ui.click(retry);
    expect(await within(modal).findByText("-4.00")).toBeInTheDocument();
    expect(within(modal).getByLabelText("对账差异说明")).toHaveValue("待核实");
    await pickSelect(modal, 0, /押金池/);
    expect(await within(modal).findByText("0.00")).toBeInTheDocument();
    expect(within(modal).queryByLabelText("对账差异说明")).toBeNull();
    expect(within(modal).queryByText("存在差异时必须填写差异原因")).toBeNull();
  });

  it("普通对账差异反向时清空旧原因并使用最新预览重新确认", async () => {
    vi.mocked(reconciliationsApi.preview)
      .mockResolvedValueOnce({ system_balance: "100.00" })
      .mockResolvedValueOnce({ system_balance: "80.00" });
    const create = vi.mocked(reconciliationsApi.create).mockRejectedValueOnce({
      isAxiosError: true, response: { status: 422, data: {
        code: "VALIDATION_ERROR", message: "系统余额已变化", details: { field: "expected_system_balance" },
      } },
    }).mockResolvedValueOnce({ auto_matched: false } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    const form = within(modal);
    await ui.type(form.getByLabelText("账面余额"), "90");
    expect(await form.findByText("-10.00")).toBeVisible();
    await ui.type(form.getByLabelText("差异原因"), "实盘少10元");
    await ui.click(form.getByRole("button", { name: /提交对账/ }));
    expect(await form.findByText("系统余额已变化")).toBeVisible();
    expect(await form.findByText("10.00")).toBeVisible();
    expect(form.getByLabelText("差异原因")).toHaveValue("");
    expect(create).toHaveBeenCalledTimes(1);
    await ui.type(form.getByLabelText("差异原因"), "再核实实盘多10元");
    await ui.click(form.getByRole("button", { name: /提交对账/ }));
    await waitFor(() => expect(create).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_system_balance: "80.00", reason: "再核实实盘多10元",
    })));
  });

  it("新增对账提交配置的自定义字段", async () => {
    customReceipt("FUNDRECON");
    const preview = vi.mocked(reconciliationsApi.preview)
      .mockResolvedValueOnce({ system_balance: "800.00" })
      .mockResolvedValueOnce({ system_balance: "820.00" });
    const create = vi.mocked(reconciliationsApi.create).mockRejectedValueOnce(reasonError).mockResolvedValueOnce({
      id: 1, pool_id: 1, reconciled_on: today(), account_label: "经营主池", status: "OPEN",
      system_balance: "820.00", statement_balance: "800.00", difference: "-20.00", auto_matched: false,
    });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }, { timeout: 10_000 }));
    const modal = await screen.findByRole("dialog", { name: "新增资金对账" }, { timeout: 10_000 });
    await within(modal).findByRole("combobox", { name: "资金账户" }, { timeout: 10_000 });
    await pickSelect(modal, 0, /经营主池/);
    expect(modal.querySelector(".ant-picker")).toBeNull();
    expect(modal.querySelector('input[type="hidden"][id$="reconciled_on"]')).toHaveValue(today());
    expect(within(modal).queryByLabelText("对账账户")).toBeNull();
    await ui.type(within(modal).getByLabelText("账面余额"), "800");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "对账凭据");
    expect(await within(modal).findByText("0.00")).toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: /提交对账/ }));
    expect(await within(modal).findByText("存在差异时必须填写差异原因")).toBeInTheDocument();
    expect(await within(modal).findByText("-20.00")).toBeInTheDocument();
    expect(within(modal).getByText("820.00")).toBeInTheDocument();
    expect(preview).toHaveBeenLastCalledWith(1, today());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ expected_system_balance: "800.00" }));
    await ui.type(within(modal).getByLabelText("差异原因"), "刚补记收入");
    await ui.click(within(modal).getByRole("button", { name: /提交对账/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({
      pool_id: 1, reconciled_on: today(), statement_balance: "800", reason: "刚补记收入", expected_system_balance: "820.00",
      form_extra: { receipt: "对账凭据" },
    }));
  });

  it("核销对账提交配置的自定义字段", async () => {
    customReceipt("FUNDCLEAR");
    vi.mocked(reconciliationRows).mockResolvedValueOnce([{
      id: 21, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营账户",
      system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN",
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /^核\s*销$/ }));
    const modal = modalContent();
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    const summary = within(modal).getByRole("region", { name: "对账摘要" });
    expect(summary).toHaveTextContent("经营账户 · 2026-10-18");
    expect(summary).toHaveTextContent("系统余额800.00账面余额900.00登记差异100.00");
    const reason = within(modal).getByLabelText("处理说明");
    await ui.type(reason, "   ");
    await ui.click(within(modal).getByRole("button", { name: /确认核销/ }));
    expect(await within(modal).findByText("请填写处理说明")).toBeVisible();
    expect(reconciliationsApi.resolve).not.toHaveBeenCalled();
    await ui.clear(reason);
    await ui.type(reason, "完成核对");
    await ui.type(await within(modal).findByLabelText("自定义凭据"), "核销凭据");
    await ui.click(within(modal).getByRole("button", { name: /确认核销/ }));
    await waitFor(() => expect(vi.mocked(reconciliationsApi.resolve)).toHaveBeenCalledWith(
      21, "完成核对", [1], { receipt: "核销凭据" },
    ));
  });

  it("对账状态列显示未核销/已核销（对齐后端 ReconciliationStatus 语义）", async () => {
    vi.mocked(reconciliationRows).mockResolvedValue([
      { id: 31, pool_id: 1, reconciled_on: "2026-10-18", account_label: "经营账户", system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN" },
      { id: 33, pool_id: 1, reconciled_on: "2026-10-16", account_label: "经营主池", system_balance: "0.00", statement_balance: "0.00", difference: "0.00", status: "RESOLVED", auto_matched: true },
      { id: 32, pool_id: 1, reconciled_on: "2026-10-17", account_label: "经营账户", system_balance: "800.00", statement_balance: "800.00", difference: "0.00", status: "RESOLVED" },
    ]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    expect(await screen.findByRole("cell", { name: "未核销" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "已核销" })).toBeInTheDocument();
    const matched = screen.getByRole("cell", { name: "已对平" }).closest("tr")!;
    expect(within(matched).queryByRole("button", { name: "核销" })).toBeNull();
    // 不再出现质量域语义的「未结算/已处置」
    expect(screen.queryByText("已处置")).toBeNull();
  });



  it("新增对账带入筛选账户并查到当前列表之外的当日原记录", async () => {
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "500.00" });
    let failLookup = true;
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ limit, offset, pool_id, start, end }) => {
      if (limit === 1 && start && failLookup) {
        failLookup = false;
        throw new Error("查询失败");
      }
      const items = pool_id === 2 && start === today() && end === today() ? [{
        id: 41, pool_id: 2, reconciled_on: today(), account_label: "押金池", status: "OPEN",
        system_balance: "500.00", statement_balance: "502.00", difference: "2.00", operator: "张三",
      }] : [];
      return { items, total: items.length, limit, offset };
    });
    renderLight(<FinancePage initialFundsTab="reconciliations" />, { user: "admin" });
    const filter = await screen.findByRole("combobox", { name: "对账资金账户" });
    await waitFor(() => expect(filter).toBeEnabled());
    await ui.click(filter);
    await ui.click(await screen.findByTitle("押金池"));
    const open = screen.getByRole("button", { name: "新增对账" });
    await waitFor(() => expect(open).toBeEnabled());
    await ui.click(open);
    const modal = within(await screen.findByRole("dialog", { name: "新增资金对账" }));
    expect(await modal.findByText(today())).toBeVisible();
    expect(await modal.findByText("已有对账记录查询失败")).toBeVisible();
    expect(modal.getByRole("button", { name: "提交对账" })).toBeDisabled();
    await ui.click(modal.getByRole("button", { name: /重\s*试/ }));
    await ui.click(await modal.findByText("查看原记录"));
    expect(modal.getByText("操作人 张三")).toBeVisible();
    expect(modal.getByRole("button", { name: "提交对账" })).toBeDisabled();
    expect(reconciliationsApi.create).not.toHaveBeenCalled();
  });

  it("新增对账预检：命中唯一约束（池+日期）时阻断提交并提示调整", async () => {
    vi.mocked(reconciliationsApi.preview).mockResolvedValue({ system_balance: "800.00" });
    // 初始加载即带入一条「同池+同日期」记录，模拟重复对账场景。
    vi.mocked(reconciliationRows).mockResolvedValueOnce([
      { id: 30, pool_id: 1, reconciled_on: today(), account_label: "经营账户", system_balance: "800.00", statement_balance: "900.00", difference: "100.00", status: "OPEN" },
    ]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "对账" }));
    await ui.click(await screen.findByRole("button", { name: /新增对账/ }));
    const modal = modalContent();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("账面余额"), "900.00");
    await ui.click(screen.getByRole("button", { name: /提交对账/ }));
    expect(await within(modal).findByText("该资金账户在此日期已有对账记录")).toBeVisible();
    expect(within(modal).getByRole("button", { name: "提交对账" })).toBeDisabled();
    const summary = within(modal).getByText("查看原记录");
    await ui.click(summary);
    expect(summary.closest("details")).toHaveTextContent("账面余额900.00登记差异100.00");
    expect(vi.mocked(reconciliationsApi.create)).not.toHaveBeenCalled();
    await pickSelect(modal, 0, /押金池/);
    await waitFor(() => expect(within(modal).queryByText("该资金账户在此日期已有对账记录")).toBeNull());
    await waitFor(() => expect(within(modal).getByRole("button", { name: "提交对账" })).toBeEnabled());
  });

});
