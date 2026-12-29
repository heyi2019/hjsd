vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { proofs: async (type: string, number: string) =>
    type === "cashflow" && number === "SR00043" ? [{ id: 81, file_name: "凭证.mp4" }] : [] },
}));

import { restoreFinanceColumnsAfterTest, setupFinancePage, depositRows, deposits, pickSelect, ui, pools } from "@fixtures/finance/financePageSetup";
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { FinancePage } from "@/finance/FinancePage";
import { Form } from "antd";
import { today } from "@/shared/lib/format";
import * as sessionState from "@/shared/state/session";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useDepositSettlementActions } from "@/finance/deposits/useDepositSettlementActions";
import { useDepositActions } from "@/finance/deposits/useDepositActions";
import { DepositSourceOrderField } from "@/finance/deposits/DepositSourceOrderField";
import { usePartyOptionSearch } from "@/shared/forms/party-input/usePartyOptionSearch";
import { appMessage } from "@/shared/ui/appFeedback";
import { depositsApi } from "@/shared/api/deposits.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { employeesApi } from "@/shared/api/org.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { optionSetsApi } from "@/shared/api/options.api";
import { poolsApi } from "@/shared/api/pools.api";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { optionSet } from "@fixtures/shared/api/api-responses";
import { OPTION_SET_SEED } from "@fixtures/shared/seeds/optionSetsSeed";

setupFinancePage("standard");

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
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

beforeEach(() => {
  vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
    ...OPTION_SET_SEED.map((set) => optionSet(set)),
    optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "source_01", label: "同行推荐" }] }),
  ] });
  clearOptionSetsCache();
});

async function changeAndFlushPartySearch(input: HTMLElement, value: string) {
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value } });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  } finally {
    vi.useRealTimers();
  }
}

function mockMobileViewport() {
  const original = vi.mocked(window.matchMedia).getMockImplementation()!;
  const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    ...original(query), matches: query.includes("max-width: 640px"),
  }));
  onTestFinished(() => { media.mockRestore(); });
}

async function enterDepositAmount(input: HTMLElement, amount: string) {
  await ui.click(input);
  await ui.paste(amount);
}

describe("FinancePage：押金占用", () => {
  describe("手机押金明细", () => {
    beforeEach(mockMobileViewport);

    it("手机押金使用全账簿汇总，展开后按流水展示操作人和可用操作", async () => {
      vi.mocked(depositsApi.page).mockResolvedValue({
        items: [{ ...deposits[0], operator: "登记甲", customer_no: "KH0012", customer_name: "清川",
          action_history: [
            { action: "HOLD", flow_no: "ZC00042", amount: "500.00", occurred_on: "2026-10-01", operator: "登记甲", operator_user_ids: [] },
            { action: "RETURN", flow_no: "SR00043", amount: "200.00", occurred_on: "2026-10-02", operator: "录入乙", operator_user_ids: [2, 1], form_extra: { 退还渠道: "支付宝" } },
          ],
          operation_operators: [
            { operation_key: "RELEASE", occurred_at: "2026-10-02T09:00:00", operator_user_ids: [2] },
            { operation_key: "UPDATE", occurred_at: "2026-10-03T09:00:00", operator_user_ids: [1] },
          ],
        }],
        total: 31, limit: 10, offset: 0,
        totals: { held: "7300.00", paid: "8800.00", returned: "1400.00", lost: "100.00" },
      });
      renderLight(<FinancePage />, { user: "finance" });
      await ui.click(screen.getByRole("tab", { name: "押金" }));
      const record = (await screen.findByText("CP0016", {}, { timeout: 5000 })).closest(".h5-record") as HTMLElement;
      const row = within(record);
      expect(screen.getByText("31 笔")).toBeVisible();
      for (const amount of ["¥7,300.00", "¥8,800.00", "¥1,400.00", "¥100.00"]) {
        expect(within(screen.getByLabelText("押金汇总")).getByText(amount)).toBeVisible();
      }
      expect(record).toHaveTextContent("剩余¥300.00");
      expect(record).toHaveTextContent("KH0012 · 清川");
      expect(row.queryByRole("button", { name: /释放|登记损失/ })).toBeNull();
      await ui.click(row.getByRole("button", { name: "展开详情" }));
      expect(record).toHaveTextContent("登记人登记甲");
      const history = within(row.getByRole("table", { name: "动作明细" }));
      expect(history.getAllByRole("row")).toHaveLength(4);
      expect(history.getByText("ZC00042").closest("tr")).toHaveTextContent("历史操作人未留存");
      const release = history.getByText("SR00043").closest("tr");
      expect(release).toHaveTextContent("财务、管理员");
      expect(release).toHaveTextContent("¥200.00");
      expect(await within(release!).findByRole("button", { name: "播放释放凭证1" })).toBeEnabled();
      expect(history.queryByRole("button", { name: "播放占用凭证1" })).toBeNull();
      expect(release).toHaveTextContent(/退还渠道.*支付宝/);
      expect(history.getByText("最后编辑")).toBeVisible();
      expect(row.getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
      expect(row.getByRole("button", { name: "登记损失" })).toBeEnabled();
      await ui.click(row.getByRole("button", { name: /^释\s*放$/ }));
      expect(await screen.findByRole("dialog", { name: "押金释放" })).toBeVisible();
    });

    it("手机押金遵循后台隐藏列，结清的工作室押金仍能补关联", async () => {
      restoreFinanceColumnsAfterTest();
      vi.mocked(listColumnsApi.all).mockResolvedValue([{
        code: "DEPOSITS", label: "押金占用",
        columns: ["operation_operators", "paid_amount", "status", "customer", "operator"].map((key, sort_order) =>
          ({ key, label: key, locked: false, is_visible: false, sort_order })),
      }]);
      vi.mocked(depositRows).mockResolvedValue([{
        ...deposits[0], ledger_type: "STUDIO", source_order_id: null, counterparty_id: null, counterparty_no: null,
        customer_name: "不可显示的姓名", status: "RETURNED", returned_amount: "500.00", remaining_amount: "0.00",
        available_actions: [], operator: "历史登记人",
        operation_operators: [{ operation_key: "CREATE", occurred_at: "2026-10-01T09:00:00", operator_user_ids: [1] }],
      }]);
      renderLight(<FinancePage />, { user: "admin" });
      await ui.click(screen.getByRole("tab", { name: "押金" }));
      const record = (await screen.findByText("工作室运营押金")).closest(".h5-record") as HTMLElement;
      const row = within(record);
      expect(record).toHaveTextContent("剩余¥0.00");
      expect(record).not.toHaveTextContent(/不可显示的姓名|已退|500.00/);
      await ui.click(row.getByRole("button", { name: "展开详情" }));
      expect(record).not.toHaveTextContent(/不可显示的姓名|历史登记人|动作明细/);
      expect(row.getByRole("button", { name: "补关联" })).toBeEnabled();
      expect(row.getByRole("button", { name: /释\s*放/ })).toBeDisabled();
      expect(row.getByRole("button", { name: "登记损失" })).toBeDisabled();
    });
  });

  it("手机按编号查询、重新加载并选中押金来源订单", async () => {
    const original = vi.mocked(window.matchMedia).getMockImplementation()!;
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...original(query), matches: query.includes("max-width: 640px") }));
    onTestFinished(() => { media.mockRestore(); });
    let failed = false;
    vi.mocked(ordersApi.listPage).mockImplementation(async ({ keyword } = {}) => {
      if (keyword === "HS1042" && !failed) { failed = true; throw new Error("搜索中断"); }
      return { items: keyword ? [{ id: 782, order_no: "HS1042" }] : [], total: keyword ? 1 : 0, limit: 20, offset: 0 } as never;
    });
    renderLight(<Form><DepositSourceOrderField /></Form>, { user: "admin" });
    const input = screen.getByRole("combobox", { name: "来源订单编号" });
    await ui.click(input);
    await changeAndFlushPartySearch(input, "HS1042");
    await ui.click(await screen.findByRole("button", { name: "重新加载" }));
    const option = await screen.findByRole("option", { name: "HS1042" });
    expect(option).toBeVisible();
    expect(option.closest(".ant-select-dropdown")).toHaveClass("ant-select-dropdown-placement-topLeft");
    expect(input).toHaveValue("HS1042");
    await ui.click(screen.getByRole("option", { name: "HS1042" }));
    expect(input.closest(".ant-select")).toHaveTextContent("HS1042");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("已结清工作室押金可补关联合作方", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], ledger_type: "STUDIO", counterparty_id: null, counterparty_no: null, status: "RETURNED", available_actions: [] }] as never);
    vi.mocked(counterpartiesApi.options).mockResolvedValue([{ id: 23, counterparty_no: "CP0023", display_name: "合作方甲" }]);
    vi.mocked(depositsApi.linkCounterparty).mockResolvedValue({ ...deposits[0], counterparty_id: 23 } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: "补关联" }));
    const modal = await screen.findByRole("dialog", { name: "补关联合作方" });
    await ui.click(within(modal).getByLabelText("合作方"));
    await screen.findByText("CP0023 · 合作方甲", { selector: ".ant-select-item-option-content" });
    vi.mocked(counterpartiesApi.options).mockRejectedValueOnce(new Error("搜索失败"));
    const search = within(modal).getByRole("combobox");
    fireEvent.change(search, { target: { value: "合作方" } });
    const retry = await within(modal).findByRole("button", { name: "重新加载" });
    expect(screen.queryByText("CP0023 · 合作方甲", { selector: ".ant-select-item-option-content" })).toBeNull();
    await ui.click(retry);
    expect(counterpartiesApi.options).toHaveBeenLastCalledWith(undefined, "合作方");
    await ui.click(search);
    await ui.click(await screen.findByText("CP0023 · 合作方甲", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(depositsApi.linkCounterparty).toHaveBeenCalledWith(11, 23));
  });
  it("重新打开押金关联搜索时等待新结果，不复用上次选项", async () => {
    let resolveNext!: (value: { id: number }[]) => void;
    const load = vi.fn().mockResolvedValueOnce([{ id: 1 }]).mockReturnValueOnce(new Promise((resolve) => { resolveNext = resolve; }));
    const { result, rerender } = renderHook(({ enabled }) => usePartyOptionSearch(load, enabled), { initialProps: { enabled: true } });
    await waitFor(() => expect(result.current.rows).toEqual([{ id: 1 }]));
    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(result.current.loading).toBe(true);
    expect(result.current.rows).toEqual([]);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => resolveNext([{ id: 2 }]));
    expect(result.current.rows).toEqual([{ id: 2 }]);
  });
  it("押金关联方选项结构异常时提示并可重试", async () => {
    const load = vi.fn().mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce([{ id: 1 }]);
    const { result } = renderHook(() => usePartyOptionSearch(load));
    await waitFor(() => expect(result.current.error?.message).toBe("搜索数据不完整，请重新加载"));
    expect(result.current.rows).toEqual([]);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.rows).toEqual([{ id: 1 }]));
    expect(result.current.error).toBeNull();
  });
  it.each(["释放", "损失"])("押金%s提交后离开资金中心，旧操作完成时不再刷新页面", async (action) => {
    const load = vi.fn().mockResolvedValue(undefined);
    if (action === "释放") vi.mocked(depositsApi.release).mockResolvedValueOnce({} as never);
    else vi.mocked(depositsApi.loss).mockResolvedValueOnce({} as never);
    const { result, unmount } = renderHook(() => useDepositSettlementActions({ write: useAsyncAction(), load }));
    act(() => action === "释放" ? result.current.openReturn(deposits[0] as never) : result.current.openLoss(deposits[0] as never));
    let task!: Promise<void>;
    act(() => {
      task = action === "释放" ? result.current.submitReturn({ amount: "10", released_on: "2026-12-01" })
        : result.current.submitLoss({ amount: "10", lost_on: "2026-12-01", category: "其他", reason: "部分损失" });
    });
    expect(action === "释放" ? depositsApi.release : depositsApi.loss).toHaveBeenCalledTimes(1);
    unmount();
    await task;
    expect(load).not.toHaveBeenCalled();
  });

  it.each(["释放", "损失"] as const)("押金%s已保存后刷新失败不误报写入失败", async (action) => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(depositsApi.release).mockResolvedValue({} as never);
    vi.mocked(depositsApi.loss).mockResolvedValue({} as never);
    const { result } = renderHook(() => {
      const write = useAsyncAction();
      return { write, settlement: useDepositSettlementActions({ write, load: async () => { throw new Error("刷新失败"); } }) };
    });
    act(() => action === "释放" ? result.current.settlement.openReturn(deposits[0] as never) : result.current.settlement.openLoss(deposits[0] as never));
    await act(async () => action === "释放"
      ? result.current.settlement.submitReturn({ amount: "10", released_on: "2026-12-01" })
      : result.current.settlement.submitLoss({ amount: "10", lost_on: "2026-12-01", category: "其他", reason: "测试" }));
    expect(action === "释放" ? depositsApi.release : depositsApi.loss).toHaveBeenCalledTimes(1);
    expect(result.current.write.error).toBeNull();
    expect(warning).toHaveBeenCalledWith("押金已保存，但刷新失败，请手动刷新");
    warning.mockRestore();
  });
  it("业务押金可选择客户并在没有合作方时提交", async () => {
    vi.mocked(customersApi.options).mockResolvedValue([{ id: 42, customer_no: "CUS0042", display_name: "测试客户" }]);
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map((pool) => ({ ...pool, is_default: pool.id === 2 })));
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const dialog = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "资金账户" }).closest(".ant-select")).toHaveTextContent("押金池"));
    await pickSelect(dialog, 0, /经营主池/);
    const amount = within(dialog).getByLabelText("占用金额");
    await ui.type(amount, "0.00");
    await ui.click(within(dialog).getByRole("button", { name: "确认占用" }));
    expect(await within(dialog).findByText("占用金额必须大于 0")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.clear(amount);
    await ui.type(amount, "100");
    const customer = within(dialog).getByRole("combobox", { name: "客户" });
    await ui.click(customer);
    await changeAndFlushPartySearch(customer, "测试");
    await ui.click(await screen.findByRole("option", { name: /CUS0042 · 测试客户/ }));
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "客户" }).closest(".ant-select")).toHaveTextContent("CUS0042 · 测试客户"));
    await ui.click(within(dialog).getByRole("button", { name: "确认占用" }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      ledger_type: "BUSINESS", customer_id: 42, counterparty_id: undefined,
    }), expect.any(String)));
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
    await ui.type(within(modal).getByRole("combobox", { name: "合作方" }), "平台甲");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：平台甲" }));
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "合作方分类" }).closest(".ant-select")).toHaveTextContent("平台"));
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

  it("工作室押金必须填写合作方，不能关联来源订单", async () => {
    // 新建合作方需要可用的类型字典；不设 is_default，才能命中「请选择合作方分类」校验。
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PLATFORM", label: "平台" }] }),
    ] });
    vi.mocked(depositsApi.create).mockResolvedValueOnce({ id: 12 } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = (await screen.findByText("新增押金占用")).closest(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    await enterDepositAmount(within(modal).getByLabelText("占用金额"), "500.00");
    await pickSelect(modal, 1, /工作室运营押金/);
    expect(within(modal).queryByLabelText("来源订单编号")).not.toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: "确认占用" }));
    expect(await within(modal).findByText("工作室运营押金必须选择合作方")).toBeInTheDocument();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.type(within(modal).getByRole("combobox", { name: "合作方" }), "临时平台");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：临时平台" }));
    await ui.click(within(modal).getByRole("button", { name: "确认占用" }));
    // 新建合作方资料未填全（来源/分类）时提交被表单校验拦截，不落库。
    await waitFor(() => expect(document.querySelectorAll(".ant-form-item-explain-error").length).toBeGreaterThan(0));
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.clear(within(modal).getByLabelText("合作方名称"));
    await ui.click(within(modal).getByRole("button", { name: "确认占用" }));
    expect(await within(modal).findByText("工作室运营押金必须选择合作方")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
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

  it("押金入口展示占用、剩余、合作方和登记操作", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(screen.queryByText("押金编号")).not.toBeInTheDocument();
    expect(screen.getAllByText("300.00").length).toBeGreaterThanOrEqual(1); // 500-200
    expect(screen.getByRole("columnheader", { name: "合作方" })).toBeInTheDocument();
    expect(screen.getByText("CP0016")).toBeInTheDocument();
    expect(screen.getByText("2026-11-01")).toBeInTheDocument();
    // 断言「押金占用」这一整块（卡片标题 + 新增入口）落在资金中心独立入口内，而不是靠
    // 别处（如已卸载的总览 StatRow）凑出现次数。Tabs 开了 destroyOnHidden，未激活面板
    // 不会留在 DOM，故此处必须是面板内的唯一一份。
    const depositPanel = await screen.findByRole("tabpanel", { name: "押金" });
    expect(within(depositPanel).getByText("押金占用")).toBeInTheDocument();
    expect(within(depositPanel).getByRole("button", { name: /新增占用/ })).toBeInTheDocument();
  });

});

describe("FinancePage：押金操作", () => {
  afterEach(async () => {
    // 成功提示可能仍在队列中，须在 jsdom 退出前关闭，避免自动关闭定时器越过用例。
    await act(async () => { appMessage.destroy(); });
  });

  it("修改新合作方名称会重新搜索已有档案", async () => {
    vi.mocked(counterpartiesApi.options).mockImplementation(async (_type, keyword) => keyword === "老平台"
      ? [{ id: 99, counterparty_no: "CP0016", display_name: "老平台" }] : []);
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "新平台");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：新平台" }));
    expect(modal.queryByRole("button", { name: "选择已有" })).not.toBeInTheDocument();
    await ui.click(modal.getByRole("combobox", { name: "合作方分类" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    await ui.click(modal.getByRole("combobox", { name: "合作方来源" }));
    await ui.click(await screen.findByRole("option", { name: "同行推荐" }));
    await ui.clear(modal.getByLabelText("合作方名称"));
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "新平台甲");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：新平台甲" }));
    expect(modal.getByRole("combobox", { name: "合作方分类" }).closest(".ant-select")).toHaveTextContent("平台");
    expect(modal.getByRole("combobox", { name: "合作方来源" }).closest(".ant-select")).toHaveTextContent("同行推荐");
    await ui.clear(modal.getByLabelText("合作方名称"));
    const partner = modal.getByRole("combobox", { name: "合作方" });
    await ui.click(partner);
    await changeAndFlushPartySearch(partner, "老平台");
    await ui.click(await screen.findByRole("option", { name: /CP0016 · 老平台/ }));
    expect(modal.getByRole("combobox", { name: "合作方" }).closest(".ant-select")).toHaveTextContent("CP0016");
    expect(modal.queryByLabelText("合作方来源")).not.toBeInTheDocument();
  });

  it("修改新客户名称会重新搜索已有档案", async () => {
    vi.mocked(customersApi.options).mockImplementation(async (keyword) => keyword === "老客户"
      ? [{ id: 42, customer_no: "CUS0042", display_name: "老客户" }] : []);
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "CUSTOMER_SOURCE", options: [{ value: "source_02", label: "客户推荐" }] }),
    ] });
    clearOptionSetsCache();
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.type(modal.getByRole("combobox", { name: "客户" }), "新客户");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户" }));
    expect(modal.queryByRole("button", { name: "选择已有" })).not.toBeInTheDocument();
    await ui.click(modal.getByRole("combobox", { name: "客户来源" }));
    await ui.click(await screen.findByRole("option", { name: "客户推荐" }));
    await ui.clear(modal.getByLabelText("客户名称"));
    await ui.type(modal.getByRole("combobox", { name: "客户" }), "新客户甲");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户甲" }));
    expect(modal.getByRole("combobox", { name: "客户来源" }).closest(".ant-select")).toHaveTextContent("客户推荐");
    await ui.clear(modal.getByLabelText("客户名称"));
    const customer = modal.getByRole("combobox", { name: "客户" });
    await ui.click(customer);
    await changeAndFlushPartySearch(customer, "老客户");
    await ui.click(await screen.findByRole("option", { name: /CUS0042 · 老客户/ }));
    expect(modal.getByRole("combobox", { name: "客户" }).closest(".ant-select")).toHaveTextContent("CUS0042");
    expect(modal.queryByLabelText("客户来源")).not.toBeInTheDocument();
  });

  it.each(["PC", "H5"])("%s 押金内新建客户填写并提交客户档案必填扩展字段", async device => {
    if (device === "H5") mockMobileViewport();
    vi.mocked(customersApi.options).mockResolvedValue([]);
    // 只模拟配置接口的返回值，验证控件取自配置，业务没有内置的客户扩展字段。
    const configured = { field_key: "test_only", label: "测试字段" };
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async scope => scope === "CUSTOMER" ? [{
      id: 21, order_type_code: "CUSTOMER", ...configured, field_type: "TEXT",
      required: true, locked: false, is_active: true, is_custom: true, sort_order: 1,
    }, {
      id: 22, order_type_code: "CUSTOMER", field_key: "test_optional", label: "选填测试字段", field_type: "TEXT",
      required: false, locked: false, is_active: true, is_custom: true, sort_order: 2,
    }, {
      id: 23, order_type_code: "CUSTOMER", field_key: "test_condition", label: "条件测试字段", field_type: "TEXT",
      required: false, required_when: { field: "source", op: "eq", values: ["source_02"] },
      locked: false, is_active: true, is_custom: true, sort_order: 3,
    }] as never : []);
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "CUSTOMER_SOURCE", options: [{ value: "source_02", label: "客户推荐", is_default: true }] }),
    ] });
    clearOptionSetsCache();
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const dialog = await screen.findByRole("dialog");
    const modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await enterDepositAmount(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "客户" }), "新客户");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户" }));
    const submit = modal.getByRole("button", { name: /确认占用|提\s*交/ });
    await ui.click(submit);
    expect(await modal.findByText(configured.label + "必填")).toBeVisible();
    expect(modal.queryByLabelText("选填测试字段")).toBeNull();
    expect(await modal.findByText("条件测试字段必填")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.type(modal.getByLabelText(configured.label), "测试值");
    await ui.type(modal.getByLabelText("条件测试字段"), "已满足");
    await ui.click(submit);
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      customer_input: { display_name: "新客户", source: "source_02", extra_values: { [configured.field_key]: "测试值", test_condition: "已满足" } },
    }), expect.any(String)));
  });

  it("搜索新客户可建档，必须选择配置的客户来源", async () => {
    vi.mocked(customersApi.options).mockResolvedValue([]);
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "CUSTOMER_SOURCE", options: [{ value: "source_02", label: "客户推荐" }] }),
    ] });
    clearOptionSetsCache();
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const dialog = await screen.findByRole("dialog");
    const modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await enterDepositAmount(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "客户" }), "新客户甲");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户甲" }));
    expect(modal.getByLabelText("客户名称")).toHaveValue("新客户甲");
    await ui.click(modal.getByRole("button", { name: "确认占用" }));
    expect(await modal.findByText("请选择客户来源")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.click(modal.getByRole("combobox", { name: "客户来源" }));
    await ui.click(await screen.findByRole("option", { name: "客户推荐" }));
    await ui.click(modal.getByRole("button", { name: "确认占用" }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      customer_input: { display_name: "新客户甲", source: "source_02" },
    }), expect.any(String)));
    expect(customersApi.create).not.toHaveBeenCalled();
  });

  it("新客户同名时确认另建，重试沿用押金请求键", async () => {
    vi.mocked(customersApi.options).mockResolvedValue([]);
    vi.mocked(depositsApi.create).mockRejectedValueOnce({ isAxiosError: true, response: { data: {
      code: "PARTICIPANT_CHOICE_REQUIRED", message: "请核对同名档案",
      details: { kind: "customer", allow_new: true, allow_update: false, candidates: [{ id: 33, number: "CUS0033", status: "ACTIVE" }] },
    } } });
    resolveMockOnce(vi.mocked(customersApi.get), { id: 33, customer_no: "CUS0033" });
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const dialog = await screen.findByRole("dialog");
    const modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await enterDepositAmount(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "客户" }), "同名客户");
    await ui.click(await screen.findByRole("button", { name: "新建客户：同名客户" }));
    await ui.click(modal.getByRole("combobox", { name: "客户来源" }));
    await ui.click(await screen.findByRole("option", { name: "微博" }));
    const submit = modal.getByRole("button", { name: "确认占用" });
    await ui.click(submit);
    await ui.click(await modal.findByRole("radio", { name: "另建同名档案" }));
    await ui.click(submit);
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(depositsApi.create).mock.calls;
    expect(calls[1][0].customer_input).toEqual({ display_name: "同名客户", source: "微博", resolution: { action: "NEW" } });
    expect(calls[1][1]).toEqual(calls[0][1]);
  });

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
    await enterDepositAmount(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "平台甲");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：平台甲" }));
    expect(modal.getByLabelText("占用金额")).toHaveValue("100");
    resolveCounterpartyConfig([
      { ...config, required_when: { field: "type", op: "eq", values: ["PLATFORM"] } },
      { ...config, id: 32, field_key: "contract", label: "合同编号", sort_order: 2, required_when: { field: "channel", op: "filled" } },
    ]);
    await waitFor(() => expect(modal.getByLabelText("签约渠道")).toBeInTheDocument());
    expect(modal.getByLabelText("占用金额")).toHaveValue("100");
    expect(modal.getByLabelText("合作方名称")).toHaveValue("平台甲");
    await ui.click(modal.getByRole("combobox", { name: "合作方分类" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    await ui.click(modal.getByRole("combobox", { name: "合作方来源" }));
    await ui.click(await screen.findByRole("option", { name: "同行推荐" }));
    const submit = modal.getByRole("button", { name: "确认占用" });
    await ui.click(submit);
    expect(await modal.findByText("签约渠道必填")).toBeVisible();
    await ui.type(modal.getByLabelText("签约渠道"), "总部");
    await ui.click(submit);
    expect(await modal.findByText("合同编号必填")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.type(modal.getByLabelText("合同编号"), "R1");
    await ui.click(submit);
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      counterparty_input: { display_name: "平台甲", type: "PLATFORM", source: "source_01", extra_values: { channel: "总部", contract: "R1" } },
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
    expect(modal.queryByText("合作方登记")).not.toBeInTheDocument();
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "放弃的草稿");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：放弃的草稿" }));
    expect(modal.getByLabelText("合作方名称")).toHaveValue("放弃的草稿");
    await ui.click(modal.getByRole("button", { name: "Close" }));
    expect(counterpartiesApi.create).not.toHaveBeenCalled();
    expect(depositsApi.create).not.toHaveBeenCalled();

    await ui.click(open);
    const dialog = screen.getByRole("dialog");
    modal = within(dialog);
    await pickSelect(dialog, 0, /经营主池/);
    await enterDepositAmount(modal.getByLabelText("占用金额"), "100");
    await ui.type(modal.getByRole("combobox", { name: "合作方" }), "新租赁平台");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：新租赁平台" }));
    expect(modal.getByLabelText("合作方名称")).toHaveValue("新租赁平台");
    await ui.click(modal.getByRole("combobox", { name: "合作方分类" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    await ui.click(modal.getByRole("button", { name: "确认占用" }));
    expect(await modal.findByText("请选择合作方来源")).toBeVisible();
    expect(depositsApi.create).not.toHaveBeenCalled();
    await ui.click(modal.getByRole("combobox", { name: "合作方来源" }));
    await ui.click(await screen.findByRole("option", { name: "同行推荐" }));
    await ui.click(modal.getByRole("button", { name: "确认占用" }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      counterparty_input: { display_name: "新租赁平台", type: "PLATFORM", source: "source_01" },
    }), expect.any(String)));
    expect(counterpartiesApi.create).not.toHaveBeenCalled();
    expect(vi.mocked(depositsApi.create).mock.calls[0][0]).not.toHaveProperty("counterparty_id", expect.anything());
  });

  it("来源订单分页缺少总数时提示错误，不继续翻页", async () => {
    vi.mocked(ordersApi.listPage).mockImplementation(async ({ keyword, offset } = {}) => {
      if (keyword === "HS1042" && !offset) return { items: [{ id: 1, order_no: "HS0001" }] } as never;
      return { items: [], total: 0 } as never;
    });
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: "新增占用" }));
    const modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    const sourceOrder = within(modal).getByRole("combobox", { name: "来源订单编号" });
    await ui.click(sourceOrder);
    await changeAndFlushPartySearch(sourceOrder, "HS1042");
    expect(await screen.findByText("来源订单数据不完整，请重新加载")).toBeVisible();
    expect(vi.mocked(ordersApi.listPage).mock.calls.some(([params]) => params?.keyword === "HS1042" && params.offset)).toBe(false);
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
    await enterDepositAmount(within(modal).getByLabelText("占用金额"), "500.00");
    const partner = within(modal).getByRole("combobox", { name: "合作方" });
    await ui.click(partner);
    await changeAndFlushPartySearch(partner, "CP0016");
    await ui.click(await screen.findByRole("option", { name: /CP0016 · 合作平台/ }));
    const sourceOrder = within(modal).getByRole("combobox", { name: "来源订单编号" });
    await ui.click(sourceOrder);
    await changeAndFlushPartySearch(sourceOrder, "HS1042");
    await ui.click(await screen.findByRole("option", { name: "HS1042" }));
    await ui.click(screen.getByRole("button", { name: "确认占用" }));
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
    await enterDepositAmount(within(content).getByLabelText("占用金额"), "500.00");
    await pickSelect(content, 1, /工作室运营押金/);
    const partner = within(content).getByRole("combobox", { name: "合作方" });
    await ui.click(partner);
    await changeAndFlushPartySearch(partner, "CP9999");
    expect(await screen.findByText("未找到匹配的合作方")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "确认占用" }));

    expect(await within(content).findByText("工作室运营押金必须选择合作方")).toBeVisible();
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

  it.each(["释放", "损失"] as const)("押金%s金额为零时在弹窗提示并阻止提交", async (action) => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: action === "释放" ? "释放" : "登记损失" }, { timeout: 10_000 }));
    const modal = within(await screen.findByRole("dialog", { name: action === "释放" ? "押金释放" : "登记押金损失" }, { timeout: 10_000 }));
    fireEvent.change(modal.getByLabelText(`${action}金额`), { target: { value: "0.00" } });
    if (action === "损失") {
      await ui.type(modal.getByLabelText("费用分类"), "违约损失");
      await ui.type(modal.getByLabelText("损失原因"), "对手方未返还");
    }
    await ui.click(modal.getByRole("button", { name: action === "释放" ? "确认释放" : "确认损失" }));
    expect(await modal.findByText(`${action}金额必须大于 0`)).toBeVisible();
    expect(action === "释放" ? depositsApi.release : depositsApi.loss).not.toHaveBeenCalled();
  });

  it.each(["PC", "H5"])("%s 编辑说明时保留配置停用的来源订单和预计日期", async device => {
    if (device === "H5") mockMobileViewport();
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async scope => scope === "FUNDDEPOSIT"
      ? ["source_order_id", "expected_release_on"].map((field_key, id) => ({ id, field_key, is_active: false })) as never : []);
    resolveMockOnce(vi.mocked(depositsApi.update), { ...deposits[0], status: "PAID" });
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", returned_amount: "0.00", available_actions: ["EDIT"] }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    if (device === "H5") await ui.click(await screen.findByRole("button", { name: "展开详情" }));
    await ui.click(await screen.findByRole("button", { name: /编\s*辑/ }));
    const modal = within(await screen.findByRole("dialog", { name: "编辑押金占用" }));
    expect(modal.queryByLabelText("来源订单编号")).toBeNull();
    await ui.type(modal.getByLabelText("说明"), "仅调整说明");
    await ui.click(modal.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(depositsApi.update).toHaveBeenCalledWith(11, expect.objectContaining({
      source_order_id: 7, expected_release_on: "2026-11-01", note: "仅调整说明",
    })));
  });

  it.each(["PC", "H5"])("%s 编辑押金不提交早于实缴日期的预计退回日", async device => {
    if (device === "H5") mockMobileViewport();
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", returned_amount: "0.00",
      paid_on: "2026-10-17", expected_release_on: "2026-10-16", source_order_id: null, available_actions: ["EDIT"] }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    if (device === "H5") await ui.click(await screen.findByRole("button", { name: "展开详情" }));
    await ui.click(await screen.findByRole("button", { name: /编\s*辑/ }));
    const modal = within(await screen.findByRole("dialog", { name: "编辑押金占用" }));
    await ui.click(modal.getByRole("button", { name: "保存修改" }));
    expect(await modal.findByText(/预计退回日期不能早于实缴日期/)).toBeVisible();
    expect(depositsApi.update).not.toHaveBeenCalled();
  });

  it("编辑时手动清空可见来源订单明确提交解除关联", async () => {
    resolveMockOnce(vi.mocked(ordersApi.ledgerRow), { id: 7, order_no: "TH1021" });
    resolveMockOnce(vi.mocked(depositsApi.update), { ...deposits[0], source_order_id: null });
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", returned_amount: "0.00", available_actions: ["EDIT"] }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /编\s*辑/ }));
    const modal = within(await screen.findByRole("dialog", { name: "编辑押金占用" }));
    const field = modal.getByRole("combobox", { name: "来源订单编号" }).closest(".ant-select")!;
    await waitFor(() => expect(field).toHaveTextContent("TH1021"));
    fireEvent.mouseDown(field.querySelector(".ant-select-clear")!);
    await ui.click(modal.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(depositsApi.update).toHaveBeenCalledWith(11, expect.objectContaining({ source_order_id: null })));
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
    expect(within(row).queryByRole("button", { name: "删除" })).toBeNull();
    expect(within(row).queryByRole("button", { name: /取\s*消/ })).not.toBeInTheDocument();
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    expect(await screen.findByText("编辑押金占用")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("原操作人"));
    expect(screen.getByLabelText("占用金额")).toHaveValue("500.00");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "来源订单编号" }).closest(".ant-select")).toHaveTextContent("TH1021"));
    expect(screen.getByRole("combobox", { name: "合作方" }).closest(".ant-select")).toHaveTextContent("CP0016");
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(depositsApi.update)).toHaveBeenCalledWith(11, expect.objectContaining({ counterparty_id: 99, amount: "500.00", paid_on: "2026-10-17" })));
  });

  it("押金保存中切换编辑目标，旧响应成功提示带原押金前缀且不关闭当前弹窗", async () => {
    const success = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    let resolveUpdate!: (value: unknown) => void;
    vi.mocked(depositsApi.update).mockImplementationOnce(
      () => new Promise((resolve) => { resolveUpdate = resolve; }) as never,
    );
    const load = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => {
      const write = useAsyncAction();
      return { write, actions: useDepositActions({ load, write }) };
    });
    try {
      const choice = { needsChoice: false, decision: undefined } as never;
      const customerChoice = { needsChoice: false, decision: undefined } as never;
      const values = { pool_id: 1, amount: "500.00", paid_on: "2026-10-01", note: "测试" };
      // 打开目标 A 并发起保存，token 绑定目标 A 的会话。
      act(() => result.current.actions.openDepositEdit(deposits[0] as never));
      let submitPromise!: Promise<void>;
      act(() => {
        submitPromise = result.current.actions.submitDeposit(values, choice, customerChoice);
      });
      await waitFor(() => expect(depositsApi.update).toHaveBeenCalledTimes(1));
      // 更新请求返回前切到目标 B，会话 key 变化令旧 token 失效。
      act(() => result.current.actions.openDepositEdit({ ...deposits[0], id: 12 } as never));
      await act(async () => { resolveUpdate({ id: 12 }); await submitPromise; });
      // 旧响应只报带前缀的提示，且不关闭当前（目标 B）弹窗。
      expect(success).toHaveBeenCalledWith("原押金：押金占用已更新");
      expect(success).not.toHaveBeenCalledWith("押金占用已更新");
      expect(result.current.actions.depositEditTarget?.id).toBe(12);
      expect(result.current.actions.depositOpen).toBe(true);
    } finally {
      success.mockRestore();
      unmount();
    }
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
    await ui.type(dialog.getByRole("combobox", { name: "合作方" }), "同名平台");
    await ui.click(await screen.findByRole("button", { name: "新建合作方：同名平台" }));
    await ui.click(dialog.getByRole("combobox", { name: "合作方分类" }));
    await ui.click(await screen.findByRole("option", { name: "平台" }));
    await ui.click(dialog.getByRole("combobox", { name: "合作方来源" }));
    await ui.click(await screen.findByRole("option", { name: "同行推荐" }));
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
      counterparty_input: { display_name: "同名平台", type: "PLATFORM", source: "source_01", resolution: { action: "NEW" } },
    }), expect.any(String)]);
    expect(calls[1][1].counterparty_id).toBeUndefined();
    expect(calls[2]).toEqual(calls[1]);
  });

  it("部分损失后的押金不能编辑或取消，仍可释放和登记损失", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PARTIALLY_LOST", returned_amount: "0.00", lost_amount: "50.00", remaining_amount: "450.00", available_actions: ["RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(within(row).getByText("部分损失")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
    expect(within(row).queryByRole("button", { name: /取\s*消/ })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /释\s*放/ })).toBeEnabled();
    expect(within(row).getByRole("button", { name: "登记损失" })).toBeEnabled();
  });

  it("PC 押金只提醒未结清的逾期和今日到期记录，并可复制来源订单号", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([
      { ...deposits[0], expected_release_on: "2000-01-01", source_order_no: "HS0012", lost_amount: "20.00" },
      { ...deposits[0], id: 12, expected_release_on: today() },
      { ...deposits[0], id: 13, expected_release_on: "2000-01-01", remaining_amount: "0.00", status: "RETURNED" },
    ] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = within((await screen.findByText("HS0012")).closest("tr")!);
    expect(screen.getAllByText("已逾期")).toHaveLength(1);
    expect(screen.getByText("今日到期")).toBeVisible();
    expect(row.getByText("300.00")).toHaveClass("ui-money--strong");
    await ui.click(row.getByRole("button", { name: "复制来源订单号" }));
    expect(await navigator.clipboard.readText()).toBe("HS0012");
  });

  it("押金逐笔展示退还和损失的操作人", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], action_history: [
      { flow_no: "SR00001", action: "RETURN", occurred_on: "2026-10-01", amount: "20.00", operator_user_ids: [1], operator: "admin", form_extra: { 退还渠道: "微信" } },
      { flow_no: "SR00002", action: "RETURN", occurred_on: "2026-10-02", amount: "30.00", operator_user_ids: [2], operator: "finance", form_extra: { 退还渠道: "支付宝" } },
      { flow_no: "ZC00003", action: "LOSS", occurred_on: "2026-10-03", amount: "10.00", operator_user_ids: [1, 2], operator: "admin" },
    ] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("CP0016").closest("tr") as HTMLElement;
    expect(screen.getByRole("columnheader", { name: "登记人" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "操作记录" })).toBeInTheDocument();
    expect(row).not.toHaveTextContent("SR00001");
    expect(row).toHaveTextContent("ZC00003");
    await ui.click(within(row).getByRole("button", { name: "复制流水号" }));
    expect(await navigator.clipboard.readText()).toBe("ZC00003");
    await ui.click(within(row).getByRole("button", { name: "展开其余 2 条" }));
    expect(row).toHaveTextContent(/释放 .*SR00001.*管理员.*退还渠道.*微信/);
    expect(row).toHaveTextContent(/释放 .*SR00002.*财务.*退还渠道.*支付宝/);
    expect(row).toHaveTextContent(/损失登记（原支出重分类） .*ZC00003.*管理员、财务/);
  });

  it("押金释放单独授权，只有登记权限时隐藏释放、编辑和损失入口", async () => {
    const useRealSession = sessionState.useSession;
    const session = vi.spyOn(sessionState, "useSession").mockImplementation(() => ({
      ...useRealSession(), can: code => ["finance.center", "deposit.read", "finance.overview.read"].includes(code) || code === "deposit.post",
    }));
    onTestFinished(() => session.mockRestore());
    const view = renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await within(await screen.findByRole("table")).findByText("300.00");
    expect(screen.getByRole("button", { name: "新增占用" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /释\s*放|编\s*辑|登记损失|补关联/ })).toBeNull();
    view.unmount();
    session.mockImplementation(() => ({
      ...useRealSession(), can: code => ["finance.center", "deposit.read", "finance.overview.read"].includes(code) || code === "deposit.release",
    }));
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(await screen.findByRole("button", { name: /释\s*放/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /新增占用|编\s*辑|登记损失|补关联/ })).toBeNull();
  });

  it("押金损失登记提交原金额、日期、分类和原因", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], paid_amount: "9999999999999999.98", returned_amount: "0.00", remaining_amount: "9999999999999999.98", available_actions: ["LOSS"] }] as never);
    resolveMockOnce(vi.mocked(depositsApi.loss), { id: 91 });
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /登记损失/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    const amount = within(modal).getByLabelText("损失金额");
    fireEvent.change(amount, { target: { value: "9999999999999999.99" } });
    await ui.type(within(modal).getByLabelText("费用分类"), "违约损失");
    await ui.type(within(modal).getByLabelText("损失原因"), "对手方未按约返还");
    await ui.click(within(modal).getByRole("button", { name: "确认损失" }));
    expect(await within(modal).findByText("损失金额不得超过剩余可处理额 ¥9999999999999999.98")).toBeVisible();
    expect(within(modal).getByText("9,999,999,999,999,999.98")).toBeVisible();
    expect(depositsApi.loss).not.toHaveBeenCalled();
    await ui.clear(amount);
    await ui.type(amount, "100.00");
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


});
