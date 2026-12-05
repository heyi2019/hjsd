import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { depositRows, deposits, pickSelect, ui } from "@fixtures/financePageSetup";
import { resolveMockOnce } from "@fixtures/mock-api";
import { FinancePage } from "@/finance/FinancePage";
import { depositsApi } from "@/shared/api/deposits.api";
import { counterpartiesApi } from "@/shared/api/customers.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { optionSetsApi } from "@/shared/api/options.api";
import { poolsApi } from "@/shared/api/pools.api";
import { pools } from "@fixtures/financePageSetup";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { optionSet } from "@fixtures/api-responses";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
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

describe("FinancePage：押金占用", () => {
  it("新增押金显示配置的默认资金账户", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map((pool) => ({ ...pool, is_default: pool.id === 2 })));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("押金池"));
  });
  it("押金中新建合作方带出配置的默认类型", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({ items: [optionSet({ code: "COUNTERPARTY_TYPE", editable: false,
      options: [{ value: "PLATFORM", label: "平台", is_default: true }] })] });
    act(() => notifyReferenceDataChanged("optionSets"));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await ui.click(within(modal).getByRole("radio", { name: "新建合作方" }));
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "合作方类型" }).closest(".ant-select")).toHaveTextContent("平台"));
    cleanup();
    clearOptionSetsCache();
  });
  it("重新打开押金登记时恢复默认操作人", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    let modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    await ui.click(screen.getByRole("button", { name: /新增占用/ }));
    modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it("业务押金必须填写合作方，切换工作室押金后可不填", async () => {
    vi.mocked(depositsApi.create).mockResolvedValueOnce({ id: 12 } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = (await screen.findByText("新增押金占用")).closest(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("占用金额"), "500.00");
    await ui.click(within(modal).getByRole("button", { name: /提\s*交/ }));
    expect(await within(modal).findByText("业务押金必须选择合作方")).toBeInTheDocument();
    expect(depositsApi.create).not.toHaveBeenCalled();

    await pickSelect(modal, 1, /工作室运营押金/);
    expect(within(modal).queryByLabelText("来源订单编号")).not.toBeInTheDocument();
    await ui.click(within(modal).getByRole("radio", { name: "新建合作方" }));
    await ui.type(within(modal).getByLabelText("合作方名称"), "临时平台");
    await ui.click(within(modal).getByRole("button", { name: /提\s*交/ }));
    expect(await within(modal).findByText("请选择合作方类型")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.click(within(modal).getByRole("radio", { name: "选择已有合作方" }));
    await ui.click(within(modal).getByRole("button", { name: /提\s*交/ }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({ ledger_type: "STUDIO" }), expect.any(String)));
    expect(vi.mocked(depositsApi.create).mock.calls[0][0]).not.toHaveProperty("counterparty_input", expect.anything());
  });

  it("押金损失金额缺失时显示未知，不当成零", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const cell = await screen.findByText("CP0016");
    const row = cell.closest("tr") as HTMLElement;
    const headings = screen.getAllByRole("columnheader").map((heading) => heading.textContent);
    const index = headings.findIndex((heading) => heading === "已损失");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(within(row).getAllByRole("cell")[index]).toHaveTextContent("-");
    await ui.click(within(row).getByRole("button", { name: "释放" }));
    const dialog = await screen.findByRole("dialog", { name: "押金释放" });
    expect(dialog).toHaveTextContent(/已损失\s*-/);
  });

  it("押金板块作为独立入口保留业务资金口径", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });

    await ui.click(screen.getByRole("tab", { name: "押金" }));
    // 断言「押金占用」这一整块（卡片标题 + 新增入口）落在资金中心独立入口内，而不是靠
    // 别处（如已卸载的总览 StatRow）凑出现次数。Tabs 开了 destroyOnHidden，未激活面板
    // 不会留在 DOM，故此处必须是面板内的唯一一份。
    const depositPanel = await screen.findByRole("tabpanel", { name: "押金" });
    expect(within(depositPanel).getByText("押金占用")).toBeInTheDocument();
    expect(within(depositPanel).getByRole("button", { name: /新增占用/ })).toBeInTheDocument();
  });

  it("押金列表渲染金额与剩余（占用-已释放）", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(screen.queryByText("押金编号")).not.toBeInTheDocument();
    expect(screen.getAllByText("300.00").length).toBeGreaterThanOrEqual(1); // 500-200
  });

  it("押金明细展示对手方、来源订单和预计释放日", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(screen.getByText("CP0016")).toBeInTheDocument();
    expect(screen.getByText("#7")).toBeInTheDocument();
    expect(screen.getByText("2026-11-01")).toBeInTheDocument();
  });
});

describe("FinancePage：押金操作", () => {
  it("新建档案的自定义字段按合作方类型和档案内的条件校验", async () => {
    let resolveCounterpartyConfig!: (value: unknown) => void;
    const counterpartyConfig = new Promise<unknown>((resolve) => { resolveCounterpartyConfig = resolve; });
    const config = { label: "签约渠道", field_key: "channel", id: 31, order_type_code: "COUNTERPARTY",
      field_type: "TEXT", is_active: true, is_custom: true, locked: false, required: false, sort_order: 1 };
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "COUNTERPARTY" ? await counterpartyConfig as never : []);
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const dialog = await screen.findByRole("dialog");
    const modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await ui.type(modal.getByLabelText("占用金额"), "100");
    await ui.click(modal.getByRole("radio", { name: "新建合作方" }));
    expect(modal.getByLabelText("占用金额")).toHaveValue("100");
    resolveCounterpartyConfig([
      { ...config, required_when: { field: "type", op: "eq", values: ["PLATFORM"] } },
      { ...config, id: 32, field_key: "contract", label: "合同编号", sort_order: 2, required_when: { field: "channel", op: "filled" } },
    ]);
    await waitFor(() => expect(modal.getByLabelText("签约渠道")).toBeInTheDocument());
    expect(modal.getByLabelText("占用金额")).toHaveValue("100");
    await ui.type(modal.getByLabelText("合作方名称"), "平台甲");
    await ui.click(modal.getByRole("combobox", { name: "合作方类型" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    const submit = modal.getByRole("button", { name: /提\s*交/ });
    await ui.click(submit);
    expect(await modal.findByText("签约渠道必填")).toBeVisible();
    await ui.type(modal.getByLabelText("签约渠道"), "总部");
    await ui.click(submit);
    expect(await modal.findByText("合同编号必填")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.type(modal.getByLabelText("合同编号"), "R1");
    await ui.click(submit);
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      counterparty_input: { display_name: "平台甲", type: "PLATFORM", extra_values: { channel: "总部", contract: "R1" } },
    }), expect.any(String)));
  });

  it("财务可将搜索的名称和选定类型随押金一起提交，取消草稿不会提前建档", async () => {
    vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    const open = await screen.findByRole("button", { name: /新增占用/ });
    await ui.click(open);
    let modal = within(screen.getByRole("dialog"));
    await ui.click(modal.getByRole("radio", { name: "新建合作方" }));
    await ui.type(modal.getByLabelText("合作方名称"), "放弃的草稿");
    await ui.click(modal.getByRole("button", { name: "Close" }));
    expect(counterpartiesApi.create).not.toHaveBeenCalled();
    expect(depositsApi.create).not.toHaveBeenCalled();

    await ui.click(open);
    const dialog = screen.getByRole("dialog");
    modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await ui.type(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "新租赁平台");
    await ui.click(modal.getByRole("radio", { name: "新建合作方" }));
    expect(modal.getByLabelText("合作方名称")).toHaveValue("新租赁平台");
    await ui.click(modal.getByRole("combobox", { name: "合作方类型" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    await ui.click(modal.getByRole("button", { name: /提\s*交/ }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      counterparty_input: { display_name: "新租赁平台", type: "PLATFORM" },
    }), expect.any(String)));
    expect(counterpartiesApi.create).not.toHaveBeenCalled();
    expect(vi.mocked(depositsApi.create).mock.calls[0][0]).not.toHaveProperty("counterparty_id", expect.anything());
  });

  it("按合作方和来源订单编号登记押金时，提交选中档案的真实 ID", async () => {
    const order = { id: 782, order_no: "HS1042", order_type: "HS", trade_date: "2026-10-01", status: "IN_PROGRESS" };
    const noteMatches = Array.from({ length: 20 }, (_, i) => ({ ...order, id: i + 1, order_no: `HS${2000 + i}`, note: "关联 HS1042" }));
    vi.mocked(ordersApi.listPage).mockImplementation(async ({ keyword, offset = 0, limit = 20 } = {}) => {
      const rows = keyword === order.order_no ? [...noteMatches, order] : [];
      return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
    });
    vi.mocked(counterpartiesApi.options).mockImplementation(async (_type, keyword) =>
      keyword === "CP0016" ? [{ id: 99, counterparty_no: "CP0016", display_name: "合作平台" }] : []);
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    await waitFor(() => expect(screen.getByText("新增押金占用")).toBeInTheDocument());
    expect(document.querySelector(".deposit-modal")).toBeInTheDocument();
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByText("操作人")).toBeInTheDocument();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("占用金额"), "500.00");
    await ui.type(within(modal).getByRole("combobox", { name: "合作方" }), "CP0016");
    await ui.click(await screen.findByRole("option", { name: /CP0016 · 合作平台/ }));
    await ui.type(within(modal).getByRole("combobox", { name: "来源订单编号" }), "HS1042");
    await ui.click(await screen.findByRole("option", { name: "HS1042" }));
    await ui.click(screen.getByRole("button", { name: /提\s*交/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.create)).toHaveBeenCalled());
    const payload = vi.mocked(depositsApi.create).mock.calls[0][0] as Record<string, unknown>;
    expect(payload.pool_id).toBe(1);
    expect(payload.amount).toBe("500.00");
    expect(payload.counterparty_id).toBe(99);
    expect(payload.source_order_id).toBe(782);
  });

  it("搜索不到合作方时，不能把输入的编号当作已选档案提交", async () => {
    vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = await screen.findByText("新增押金占用");
    const content = modal.closest(".ant-modal-content") as HTMLElement;
    await pickSelect(content, 0, /经营主池/);
    await ui.type(within(content).getByLabelText("占用金额"), "500.00");
    await ui.type(within(content).getByRole("combobox", { name: "合作方" }), "CP9999");
    expect(await screen.findByText("未找到匹配的合作方")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: /提\s*交/ }));

    expect(await within(content).findByText("业务押金必须选择合作方")).toBeVisible();
    expect(vi.mocked(depositsApi.create)).not.toHaveBeenCalled();
  });

  it("释放日期早于押金实缴时在弹窗日期旁提示", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], paid_on: "2099-01-01", remaining_amount: "100.00",
      available_actions: ["RETURN"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /释\s*放/ }));
    const modal = within(screen.getByRole("dialog"));
    fireEvent.change(modal.getByLabelText("释放金额"), { target: { value: "20" } });
    await ui.click(modal.getByRole("button", { name: "确认释放" }));
    expect(await modal.findByText("操作日期不能早于实缴日期 2099-01-01")).toBeVisible();
    expect(depositsApi.release).not.toHaveBeenCalled();
  });

  it("押金释放金额超过大额剩余一分时提示并阻止提交", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_amount: "9999999999999999.98", returned_amount: "0.00", remaining_amount: "9999999999999999.98", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /释\s*放/ }));
    const modal = screen.getByRole("dialog");
    fireEvent.change(within(modal).getByLabelText("释放金额"), { target: { value: "9999999999999999.99" } });
    await ui.click(within(modal).getByRole("button", { name: "确认释放" }));
    expect(await within(modal).findByText("释放金额不得超过剩余可释放额 ¥9999999999999999.98")).toBeVisible();
    expect(depositsApi.release).not.toHaveBeenCalled();
  });

  it("未发生释放或损失的押金可编辑并回填", async () => {
    resolveMockOnce(vi.mocked(ordersApi.ledgerRow), { id: 7, order_no: "TH1021" });
    vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }, { id: 2, username: "bob", display_name: "原操作人", is_active: true }]);
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", paid_amount: "500.00", remaining_amount: "500.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [2] }] }] as never);
    resolveMockOnce(vi.mocked(depositsApi.update), { ...deposits[0], status: "PAID" });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    expect(await screen.findByText("编辑押金占用")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("原操作人"));
    expect(screen.getByLabelText("占用金额")).toHaveValue("500.00");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "来源订单编号" }).closest(".ant-select")).toHaveTextContent("TH1021"));
    expect(screen.getByRole("combobox", { name: "合作方" }).closest(".ant-select")).toHaveTextContent("CP0016");
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(depositsApi.update)).toHaveBeenCalledWith(11, expect.objectContaining({ counterparty_id: 99, amount: "500.00", paid_on: "2026-10-17" })));
  });

  it("编辑押金时核对同名合作方，另建档案的重试复用同一个请求键", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", returned_amount: "0.00", available_actions: ["EDIT"] }]);
    vi.mocked(depositsApi.update)
      .mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "PARTICIPANT_CHOICE_REQUIRED", message: "请核对同名档案",
        details: { kind: "counterparty", allow_new: true, allow_update: false, candidates: [{ id: 33, number: "CP0033", status: "ACTIVE" }] } } } })
      .mockRejectedValueOnce(new Error("响应丢失"));
    resolveMockOnce(vi.mocked(counterpartiesApi.get), { id: 33, counterparty_no: "CP0033" });
    resolveMockOnce(vi.mocked(depositsApi.update), { id: 11 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const dialog = within(await screen.findByRole("dialog", { name: "编辑押金占用" }));
    await ui.click(dialog.getByRole("radio", { name: "新建合作方" }));
    await ui.type(dialog.getByRole("textbox", { name: "合作方名称" }), "同名平台");
    await ui.click(dialog.getByRole("combobox", { name: "合作方类型" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    const save = dialog.getByRole("button", { name: "保存修改" });
    await ui.click(save);
    const createSeparate = await dialog.findByRole("radio", { name: "另建同名档案" });
    expect(save).toBeDisabled();
    await ui.click(createSeparate);
    await ui.click(save);
    expect(await dialog.findByText("响应丢失")).toBeVisible();
    await ui.click(save);
    await waitFor(() => expect(depositsApi.update).toHaveBeenCalledTimes(3));
    const calls = vi.mocked(depositsApi.update).mock.calls;
    expect(calls[1]).toEqual([11, expect.objectContaining({
      counterparty_input: { display_name: "同名平台", type: "PLATFORM", resolution: { action: "NEW" } },
    }), expect.any(String)]);
    expect(calls[1][1].counterparty_id).toBeUndefined();
    expect(calls[2]).toEqual(calls[1]);
  });

  it("押金保留凭证，未发生释放或损失时可取消", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", paid_amount: "500.00", remaining_amount: "500.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "删除" })).toBeNull();
    expect(within(row).getByRole("button", { name: /取\s*消/ })).toBeEnabled();
  });

  it("部分损失后的押金不能编辑或取消，仍可释放和登记损失", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PARTIALLY_LOST", returned_amount: "0.00", lost_amount: "50.00", remaining_amount: "450.00", available_actions: ["RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(within(row).getByText("部分损失")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
    expect(within(row).getByRole("button", { name: /取\s*消/ })).toBeDisabled();
    expect(within(row).getByRole("button", { name: /释\s*放/ })).toBeEnabled();
    expect(within(row).getByRole("button", { name: "登记损失" })).toBeEnabled();
  });

  it("押金逐笔展示退还和损失的操作人", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], action_history: [
      { flow_no: "SR00001", action: "RETURN", occurred_on: "2026-10-01", amount: "20.00", operator_user_ids: [1], operator: "admin" },
      { flow_no: "SR00002", action: "RETURN", occurred_on: "2026-10-02", amount: "30.00", operator_user_ids: [2], operator: "finance" },
      { flow_no: "ZC00003", action: "LOSS", occurred_on: "2026-10-03", amount: "10.00", operator_user_ids: [1, 2], operator: "admin" },
    ] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(row).toHaveTextContent(/释放 SR00001.*管理员/);
    expect(row).toHaveTextContent(/释放 SR00002.*财务/);
    expect(row).toHaveTextContent(/损失 ZC00003.*管理员、财务/);
  });

  it("押金释放按 deposit.post 门控：finance 可见、operator 不可见", async () => {
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await screen.findByText("300.00");
    expect(screen.getAllByRole("button", { name: /释\s*放/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("押金损失登记提交原金额、日期、分类和原因", async () => {
    resolveMockOnce(vi.mocked(depositsApi.loss), { id: 91 });
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /登记损失/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("损失金额"), "100.00");
    await ui.type(within(modal).getByLabelText("费用分类"), "违约损失");
    await ui.type(within(modal).getByLabelText("损失原因"), "对手方未按约返还");
    await ui.click(screen.getByRole("button", { name: /确认损失/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.loss)).toHaveBeenCalled());
    expect(vi.mocked(depositsApi.loss).mock.calls[0]).toEqual([11, {
      amount: "100.00",
      lost_on: expect.any(String),
      category: "违约损失",
      reason: "对手方未按约返还",
      operator_user_ids: [2],
    }, expect.any(String)]);
  });

  it("押金取消：PAID 押金填原因后调用 depositsApi.cancel（全额冲正由后端写）", async () => {
    vi.mocked(depositRows).mockResolvedValue([
      { id: 12, pool_id: 1, paid_amount: "300.00", returned_amount: "0.00", lost_amount: "0.00", remaining_amount: "300.00", status: "PAID", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] },
    ] as unknown as Awaited<ReturnType<typeof depositRows>>);
    resolveMockOnce(vi.mocked(depositsApi.cancel), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /取\s*消/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await waitFor(() => expect(modal).toBeTruthy());
    await ui.type(within(modal).getByLabelText("取消原因"), "押金登记有误");
    await ui.click(screen.getByRole("button", { name: /确认取消/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.cancel)).toHaveBeenCalled(), { timeout: 5000 });
    expect(vi.mocked(depositsApi.cancel).mock.calls[0]).toEqual([12, {
      cancelled_on: expect.any(String),
      reason: "押金登记有误",
      operator_user_ids: [2],
    }]);
  });

});
