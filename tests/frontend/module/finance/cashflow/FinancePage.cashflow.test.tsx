import userEvent from "@testing-library/user-event";
import { TransferRepairModal } from "@/finance/transfers/TransferRepairModal";
import * as pagePrefetch from "@/app/pagePrefetch";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { CashflowProof } from "@/finance/shared/ProofGallery";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { canAccessOperations, visibleFundsTabs } from "@/app/navigation";
import { reportsApi } from "@/shared/api/reports.api";
import { restoreFinanceColumnsAfterTest, setupFinancePage, cashflows, PeriodReadyProbe, pickSelect, pools, ui } from "@fixtures/finance/financePageSetup";
import { verifyFileExport } from "@fixtures/shared/fileExport";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { cashflowPage } from "@fixtures/shared/api/api-responses";
import { CashflowRecordModal } from "@/finance/cashflow/CashflowRecordLink";
import { poolsApi } from "@/shared/api/pools.api";
import { transfersApi } from "@/shared/api/transfers.api";
import * as sessions from "@/shared/state/session";
import { FinancePage } from "@/finance/FinancePage";
import { useFinanceResources } from "@/finance/controller/useFinanceResources";
import { useCashflowResources } from "@/finance/cashflow/useCashflowResources";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { OPTION_SET_SEED } from "@fixtures/shared/seeds/optionSetsSeed";
import { previousReportPeriod } from "@/shared/lib/reportPeriod";

setupFinancePage("standard");

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/attachments.api", () => ({ attachmentsApi: { download: vi.fn(), proofs: async () => [], thumbnail: async () => new Blob([], { type: "image/png" }) } }));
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

function mockMobileLayout() {
  const media = window.matchMedia("");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.includes("max-width: 640px"),
  }));
}

describe("资金流水详情操作", () => {
  const base = { number: "ZC00001", poolId: 1, poolName: "经营主池" };
  const single = { ...cashflows[0], is_reversed: false, source_type: "TRANSFER", source_id: "TRF-01", category: "TRANSFER",
    accounting_attribute: "INTERNAL_TRANSFER", transfer_pair_state: "missing" as const };
  const capital = { ...cashflows[0], ledger_type: "STUDIO", source_type: "MANUAL", order_no: undefined,
    accounting_attribute: "OPERATING_EXPENSE", category: "利润提取", revision: "r1", operator_user_ids: [1] };

  it.each([["studio.invest", "注资", "提取利润", "IN", "投资款"], ["studio.withdraw", "提取利润", "注资", "OUT", "利润提取"]] as const)(
    "仅有 %s 时可在资金中心独立登记且不请求看板及资本流水", async (grant, label, other, direction, category) => {
      const session = sessions.useSession;
      vi.mocked(cashflowsApi.withdrawalLimits).mockResolvedValue({ available: "900.00", unwithdrawn_profit: "420.75", max_amount: "420.75" });
      const can = (key: string) => key === grant;
      const access = vi.spyOn(sessions, "useSession").mockImplementation(() => ({ ...session(), can }));
      onTestFinished(() => access.mockRestore());
      expect(visibleFundsTabs(can)).toEqual(["capital"]);
      expect(canAccessOperations(can)).toBe(false);
      renderLight(<FinancePage />, { user: "admin" });
      expect(screen.getByRole("tab", { name: "资本收支" })).toBeVisible();
      const action = await screen.findByRole("button", { name: label });
      expect(screen.queryByRole("button", { name: other })).toBeNull();
      await ui.click(action);
      const submit = await screen.findByRole("button", { name: "登记入账" });
      const modal = screen.getByRole("dialog");
      await pickSelect(modal, 0, /经营主池/);
      if (grant === "studio.withdraw") {
        expect(await within(modal).findByText("¥900.00")).toBeVisible();
        expect(within(modal).getAllByText("¥420.75")).toHaveLength(2);
        for (const label of ["账户可用余额", "累计未提取利润", "本次最大可提金额"]) {
          expect(within(modal).getByText(label)).toBeVisible();
        }
      } else expect(cashflowsApi.withdrawalLimits).not.toHaveBeenCalled();
      await ui.type(modal.querySelector("#amount")!, "300.00");
      await ui.click(submit);
      await waitFor(() => expect(cashflowsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ category, direction, ledger_type: "STUDIO", pool_id: 1 }), expect.any(String)));
      expect(reportsApi.capitalLedger).not.toHaveBeenCalled();
      expect(reportsApi.investmentFlows).not.toHaveBeenCalled();
      expect(reportsApi.investment).not.toHaveBeenCalled();
    });

  it.each(["PC", "H5"])("%s 资本收支汇合两类流水并从流水号打开更正入口", async device => {
    if (device === "H5") mockMobileLayout();
    const flow = { id: 1, number: base.number, amount: "50.00", pool_id: 1, pool_name: base.poolName, day: "2026-12-25" };
    vi.mocked(reportsApi.capitalLedger).mockResolvedValue({
      IN: { items: [{ ...flow, id: 2, number: "SR00001" }], total: "50.00" },
      OUT: { items: [flow], total: "50.00" },
    });
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([capital]));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=capital"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    const investments = await screen.findAllByText("投资款");
    expect(investments).toHaveLength(2);
    expect(reportsApi.capitalLedger).toHaveBeenCalledTimes(1);
    expect(reportsApi.investmentFlows).not.toHaveBeenCalled();
    expect(screen.getAllByText("利润提取")).toHaveLength(2);
    const summary = within(investments[0].closest(".ui-stat-row") as HTMLElement);
    expect(summary.getByText("投资款").parentElement).toHaveTextContent("50.00");
    expect(summary.getByText("利润提取").parentElement).toHaveTextContent("50.00");
    expect(summary.getByText("笔数").parentElement).toHaveTextContent("2");
    if (device === "PC") expect(summary.getAllByText("1 笔")).toHaveLength(2);
    await ui.click(screen.getByRole("button", { name: base.number }));
    expect(await screen.findByText("支付凭证", { selector: ".ant-descriptions-item-label" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "编辑利润提取" })).toBeVisible();
    expect(screen.getByRole("button", { name: "删除利润提取" })).toBeVisible();
  });

  it.each(["PC", "H5"])("%s 资本收支沿用资金流水列配置，隐藏流水号和账户后不提供明细入口", async device => {
    if (device === "H5") mockMobileLayout();
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "CASHFLOW", label: "资金流水",
      columns: ["flow_no", "pool_name"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })),
    }]);
    const capitalPoolName = "资本专用测试账户";
    vi.mocked(reportsApi.capitalLedger).mockResolvedValue({
      IN: { items: [], total: "0.00" },
      OUT: { items: [{ id: 1, number: base.number, amount: "50.00",
        pool_id: 1, pool_name: capitalPoolName, day: "2026-12-25" }], total: "50.00" },
    });
    renderLight(<MemoryRouter initialEntries={["/funds?tab=capital"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    expect(await screen.findAllByText("利润提取")).toHaveLength(2);
    expect(screen.getByText("投资款").parentElement).toHaveTextContent("0.00");
    const summary = within(screen.getByText("投资款").closest(".ui-stat-row") as HTMLElement);
    expect(summary.getByText("笔数").parentElement).toHaveTextContent("1");
    expect(screen.queryByText(base.number)).toBeNull();
    expect(screen.queryByText(capitalPoolName)).toBeNull();
  });

  it("划转两侧可复制流水号并切换当前账户", async () => {
    const out = { flow_no: base.number, pool_id: 1, pool_name: base.poolName, amount: "30.00", direction: "OUT" };
    const incoming = { flow_no: "SR00002", pool_id: 2, pool_name: "押金池", amount: "30.00", direction: "IN" };
    vi.mocked(cashflowsApi.list)
      .mockResolvedValueOnce(cashflowPage([{ ...single, ...out, transfer_pair_state: "paired", transfer_peer: incoming }]))
      .mockResolvedValueOnce(cashflowPage([{ ...single, ...incoming, transfer_pair_state: "paired", transfer_peer: out }]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} />, { user: "admin" });
    const pair = within(await screen.findByRole("group", { name: "划转两侧流水" }));
    expect(pair.getByRole("button", { name: "复制转出流水号" })).toBeVisible();
    expect(pair.getByRole("button", { name: "复制转入流水号" })).toBeVisible();
    expect(pair.getByText("当前查看").closest('[aria-current="true"]')).toHaveTextContent(base.poolName);
    await ui.click(pair.getByRole("button", { name: incoming.flow_no }));
    expect(await screen.findByRole("button", { name: base.number })).toBeVisible();
    expect(screen.getByText("当前查看").closest('[aria-current="true"]')).toHaveTextContent(incoming.pool_name);
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ pool_id: 2, flow_no: incoming.flow_no }), expect.any(AbortSignal));
  });

  it("隐藏划转字段时不展示两侧流水号、账户、金额和方向", async () => {
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{ code: "CASHFLOW", label: "资金流水",
      columns: ["flow_no", "pool_name", "amount", "direction"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })) }]);
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...single, transfer_pair_state: "paired",
      transfer_peer: { flow_no: "SR00002", pool_id: 2, pool_name: "押金池", amount: "30.00", direction: "IN" } }]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} />, { user: "admin" });
    const pair = await screen.findByRole("group", { name: "划转两侧流水" });
    await waitFor(() => expect(pair).not.toHaveTextContent(/ZC00001|SR00002|经营主池|押金池|30.00|转出|转入/));
    expect(within(pair).queryByRole("button")).toBeNull();
  });

  it.each([["amount", "金额不一致"], ["date", "日期不一致"], ["deleted", "人工核查"]] as const)(
    "划转异常显示原因并禁用补录 %s", async (issue, message) => {
      vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...single,
        transfer_pair_state: "ambiguous", transfer_pair_issue: issue }]));
      renderLight(<CashflowRecordModal {...base} close={vi.fn()} onTransferRepaired={vi.fn()} />, { user: "admin" });
      await screen.findByText(base.number);
      expect(screen.getByRole("dialog")).toHaveTextContent(message);
      expect(screen.queryByRole("button", { name: "补录对端流水" })).toBeNull();
    });

  it("押金损失不显示为新增现金支出", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[0], is_reclassification: true }]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} />, { user: "admin" });
    expect(await screen.findByText(/押金损失.*不重复扣款/)).toBeVisible();
    expect(screen.queryByText("支出")).toBeNull();
  });

  it.each(["PC", "H5"])("%s 划转补录分开重试账户与操作人并保留原因", async device => {
    if (device === "H5") mockMobileLayout();
    vi.mocked(poolsApi.list).mockRejectedValueOnce(new Error("账户读取失败"));
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("人员读取失败"));
    renderLight(<TransferRepairModal row={single} poolName={base.poolName} onClose={vi.fn()} onSaved={vi.fn()} />, { user: "admin" });
    const form = within(await screen.findByRole("dialog", { name: "补录对端流水" }));
    const submit = form.getByRole("button", { name: "确认补录" });
    await ui.type(form.getByLabelText("补录原因"), "已核对银行回单");
    expect(submit).toBeDisabled();
    await ui.click(await form.findByRole("button", { name: "重试对方账户" }));
    await form.findByLabelText("对方账户");
    expect(employeesApi.list).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
    await ui.click(await form.findByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(poolsApi.list).toHaveBeenCalledTimes(2);
    expect(form.getByLabelText("补录原因")).toHaveValue("已核对银行回单");
  });

  it("划转补录无在职操作人和对方账户时分别提示并禁止提交", async () => {
    vi.mocked(poolsApi.list).mockResolvedValueOnce([]);
    vi.mocked(employeesApi.list).mockResolvedValueOnce([]);
    renderLight(<TransferRepairModal row={single} poolName={base.poolName} onClose={vi.fn()} onSaved={vi.fn()} />, { user: "admin" });
    expect(await screen.findByText("没有其他可用资金账户")).toBeVisible();
    expect(await screen.findByText("暂无可选的在职操作人")).toBeVisible();
    expect(screen.getByRole("button", { name: "确认补录" })).toBeDisabled();
  });

  it.each(["PC", "H5"])("%s 同日已实盘的划转须明确是否计入后才能补录", async device => {
    if (device === "H5") mockMobileLayout();
    const refresh = vi.fn();
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([single]));
    vi.mocked(transfersApi.repair).mockRejectedValueOnce({
      isAxiosError: true, response: { status: 422, data: {
        message: "请核对当日实盘", details: { field: "included_in_count" },
      } },
    }).mockResolvedValueOnce({ transfer_id: "TRF-01" } as never);
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onTransferRepaired={refresh} />, { user: "admin" });
    expect(await screen.findByText("划转凭证")).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: "补录对端流水" }));
    const modal = await screen.findByRole("dialog", { name: "补录对端流水" });
    await waitFor(() => expect(modal.querySelector(".ant-select-selector")).not.toBeNull());
    await pickSelect(modal, 0, /押金池/);
    const form = within(modal);
    await ui.type(form.getByLabelText("补录原因"), "核实回单");
    const submit = form.getByRole("button", { name: "确认补录" });
    await ui.click(submit);
    const counted = await form.findByRole("radio", { name: /已计入，余额不变/ });
    expect(refresh).not.toHaveBeenCalled();
    await ui.click(submit);
    expect(transfersApi.repair).toHaveBeenCalledTimes(1);
    await ui.click(counted);
    await ui.click(submit);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(transfersApi.repair).toHaveBeenLastCalledWith("TRF-01", expect.objectContaining({
      counterpart_pool_id: 2, included_in_count: true, reason: "核实回单",
    }));
  });

  it("补录转出预览原始凭证、复制流水号并按真实方向提示成功", async () => {
    const notice = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    onTestFinished(() => notice.mockRestore());
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...single, direction: "IN",
      proof_files: [{ id: 81, file_name: "回单.png" }] }]));
    vi.mocked(transfersApi.repair).mockResolvedValueOnce({ transfer_id: "TRF-01" } as never);
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onTransferRepaired={vi.fn()} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "补录对端流水" }));
    const modal = await screen.findByRole("dialog", { name: "补录对端流水" });
    const summary = within(modal).getByRole("region", { name: "原流水摘要" });
    expect(summary).toHaveTextContent(/转出（补录）待选择.*转入经营主池/);
    expect(within(summary).getByRole("button", { name: /放大查看原始凭证/ })).toBeVisible();
    await ui.click(within(summary).getByRole("button", { name: "复制原流水号" }));
    expect(await navigator.clipboard.readText()).toBe(base.number);
    await pickSelect(modal, 0, /押金池/);
    expect(summary).toHaveTextContent(/转出（补录）押金池.*转入经营主池/);
    await ui.type(within(modal).getByLabelText("补录原因"), "已核实");
    await ui.click(within(modal).getByRole("button", { name: "确认补录" }));
    await waitFor(() => expect(notice).toHaveBeenCalledWith("划转对端流水已补录：押金池 → 经营主池，¥500.00"));
  });

  it.each(["PC", "H5"])("%s 单边划转按原金额补录并刷新流水", async device => {
    if (device === "H5") mockMobileLayout();
    const refresh = vi.fn();
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([single]));
    vi.mocked(transfersApi.repair).mockResolvedValueOnce({ transfer_id: "TRF-01" } as never);
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onTransferRepaired={refresh} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "补录对端流水" }));
    const modal = await screen.findByRole("dialog", { name: "补录对端流水" });
    expect(modal).toHaveTextContent("500.00");
    await waitFor(() => expect(modal.querySelector(".ant-select-selector")).not.toBeNull());
    await pickSelect(modal, 0, /押金池/);
    await ui.type(within(modal).getByLabelText("补录原因"), "历史流水缺失");
    await ui.click(within(modal).getByRole("button", { name: "确认补录" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(transfersApi.repair).toHaveBeenCalledWith("TRF-01", expect.objectContaining({
      counterpart_pool_id: 2, reason: "历史流水缺失",
    }));
  });

  it.each(["restricted", "ambiguous", "missing"] as const)("不可确认对端时不允许补录 %s", async state => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...single, transfer_pair_state: state,
      source_id: state === "missing" ? null : single.source_id }]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onTransferRepaired={vi.fn()} />, { user: "admin" });
    await screen.findByText(base.number);
    expect(screen.queryByRole("button", { name: "补录对端流水" })).toBeNull();
  });

  it.each(["PC", "H5"])("%s 投资明细可编辑原流水且账户同名时显示编号", async device => {
    if (device === "H5") mockMobileLayout();
    const changed = vi.fn();
    vi.mocked(cashflowsApi.withdrawalLimits).mockImplementation(async poolId => ({
      available: poolId === 1 ? "88.25" : "800.00", unwithdrawn_profit: "550.00", max_amount: poolId === 1 ? "88.25" : "550.00",
    }));
    vi.mocked(poolsApi.list).mockResolvedValue(pools.map(pool => ({ ...pool, name: "同名账户" })));
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([capital]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onCapitalChanged={changed} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑利润提取" }));
    const modal = await screen.findByRole("dialog", { name: "编辑利润提取" });
    await within(modal).findByText("同名账户（POOL-A）");
    expect(await within(modal).findAllByText("¥88.25")).toHaveLength(2);
    await pickSelect(modal, 0, /同名账户（POOL-B）/);
    expect(await within(modal).findByText("¥800.00")).toBeVisible();
    expect(within(modal).getAllByText("¥550.00")).toHaveLength(2);
    expect(within(modal).queryByText("¥88.25")).toBeNull();
    expect(cashflowsApi.withdrawalLimits).toHaveBeenLastCalledWith(2, 1, expect.anything());
    await ui.click(await within(modal).findByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(cashflowsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({
      pool_id: 2, expected_revision: "r1", category: "利润提取", direction: "OUT",
    }));
  });

  it("误录注资须确认删除并沿用原流水校验", async () => {
    const changed = vi.fn();
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...capital, category: "投资款",
      direction: "IN", accounting_attribute: "SELF_REVENUE" }]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onCapitalChanged={changed} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "删除投资款" }));
    expect(cashflowsApi.remove).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(cashflowsApi.remove).toHaveBeenCalledWith(1, { expected_revision: "r1", expected: {
      pool_id: 1, occurred_on: "2026-10-17", direction: "IN", amount: "500.00",
    } });
  });

  it("缺少提取权限时不能凭工作室编辑删除权限更正利润提取", async () => {
    const session = sessions.useSession;
    const access = vi.spyOn(sessions, "useSession").mockImplementation(() => ({ ...session(), can: key => key !== "studio.withdraw" }));
    onTestFinished(() => access.mockRestore());
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([capital]));
    renderLight(<CashflowRecordModal {...base} close={vi.fn()} onCapitalChanged={vi.fn()} />, { user: "admin" });
    await screen.findByText(base.number);
    expect(screen.queryByRole("button", { name: /编辑利润提取|删除利润提取/ })).toBeNull();
  });
});

describe("FinancePage：资金流水", () => {
  it("筛选无流水时说明当前条件并能清空筛选恢复列表", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) =>
      params?.keyword ? cashflowPage([]) : cashflowPage([cashflows[0]]));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    await ui.type(screen.getByLabelText("流水搜索"), "无匹配流水");
    expect(await screen.findByText("没有符合条件的资金流水，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空资金流水筛选条件" }));
    expect(await screen.findByText("ZC00001")).toBeVisible();
    expect(screen.getByLabelText("流水搜索")).toHaveValue("");
  });
  it("资金流水卸载后旧刷新回调不再发起请求", async () => {
    vi.mocked(cashflowsApi.list).mockClear();
    const { result, unmount } = renderHook(() => useCashflowResources(false, { period: null } as never));
    const reload = result.current.fetchCashflows;
    unmount();
    await act(async () => { await reload(); });
    expect(cashflowsApi.list).not.toHaveBeenCalled();
  });
  it("PC 资金明细按账簿和方向联动类别并清除失效条件", async () => {
    renderLight(<MemoryRouter><FinancePage initialFundsTab="cashflows" /></MemoryRouter>, { user: "admin" });
    await screen.findByText("ZC00001");
    async function choose(name: string, label: string) {
      await ui.click(screen.getByRole("combobox", { name }));
      await ui.click(await screen.findByText(label, { selector: ".ant-select-item-option-content" }));
    }
    await choose("流水中类别筛选", "买入");
    await choose("流水方向", "收入");
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN", category: undefined }), expect.any(AbortSignal)));
    await choose("流水账簿", "工作室运营");
    expect(screen.queryByRole("group", { name: "当前筛选条件" })).toBeNull();
    await ui.click(screen.getByRole("combobox", { name: "流水中类别筛选" }));
    const choices = within(document.querySelector<HTMLElement>(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")!);
    expect(await choices.findByText("投资款")).toBeVisible();
    expect(choices.getByText("押金退回")).toBeVisible();
    for (const label of ["利润提取", "买入", "售出", "押金占用"]) expect(choices.queryByText(label)).toBeNull();
    await ui.keyboard("{Escape}");
    await ui.click(screen.getByRole("button", { name: "恢复本期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: undefined, ledger_type: undefined }), expect.any(AbortSignal)));
  });

  it("PC 总览流入流出下钻限定方向和期间，返回后普通流水不带下钻限制", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    for (const [label, direction] of [["流入", "IN"], ["流出", "OUT"]]) {
      const panel = await screen.findByRole("region", { name: "本期资金变化" });
      await ui.click(within(panel).getByText(label));
      await screen.findByRole("button", { name: "返回总览" });
      await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
        direction, balance_flows: true, exclude_transfers: true, occurred_from: expect.any(String), occurred_to: expect.any(String), offset: 0,
      }), expect.any(AbortSignal)));
      expect(screen.queryByRole("combobox", { name: "流水方向" })).toBeNull();
      await ui.click(screen.getByRole("button", { name: "返回总览" }));
    }
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      direction: undefined, balance_flows: undefined, exclude_transfers: undefined, offset: 0,
    }), expect.any(AbortSignal)));
  });

  it("资金明细按收支方向展示工作室科目并按共用编码筛选", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      ...OPTION_SET_SEED.filter(set => !["STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM"].includes(set.code)),
      { code: "STUDIO_EXPENSE_ITEM", options: [{ value: "rent", label: "房租支出" }] },
      { code: "STUDIO_INCOME_ITEM", options: [{ value: "rent", label: "转租收入" }] },
    ] } as never);
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], ledger_type: "STUDIO", source_type: "MANUAL", flow_no: "ZC00801", category: "rent", direction: "OUT" },
      { ...cashflows[1], ledger_type: "STUDIO", source_type: "MANUAL", flow_no: "SR00802", category: "rent", direction: "IN" },
    ]));
    mockMobileLayout();
    renderLight(<MemoryRouter><FinancePage initialFundsTab="cashflows" /></MemoryRouter>, { user: "admin" });
    expect(await screen.findByText("房租支出")).toBeVisible();
    expect(screen.getByText("转租收入")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: /^筛选/ }));
    await ui.click(screen.getByRole("combobox", { name: "流水中类别筛选" }));
    await ui.click(await screen.findByText("房租支出 / 转租收入"));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: "rent" }), expect.any(AbortSignal)));
    const summary = within(screen.getByRole("group", { name: "当前筛选条件" }));
    for (const [control, option] of [["流水资金账户", "经营主池"], ["流水账簿", "工作室运营"], ["流水核算属性", "工作室运营支出"]]) {
      await ui.click(screen.getByRole("combobox", { name: control }));
      await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    }
    for (const label of ["类别：房租支出 / 转租收入", "资金账户：经营主池", "账簿：工作室运营", "核算属性：工作室运营支出"]) {
      await ui.click(summary.getByRole("button", { name: "移除" + label }));
      expect(summary.queryByRole("button", { name: "移除" + label })).toBeNull();
    }
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      pool_id: undefined, ledger_type: undefined, accounting_attribute: undefined, category: undefined,
    }), expect.any(AbortSignal)));

  });

  it("分期取消退款显示退款类别及来源", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], flow_no: "ZC-REFUND", category: "REFUND", accounting_attribute: "REFUND", source: "INSTALLMENT", source_type: "INSTALLMENT", direction: "OUT" },
    ]));
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = (await screen.findByText("ZC-REFUND")).closest("tr") as HTMLElement;
    expect(within(row).getAllByText("退款")).toHaveLength(2);
    expect(within(row).getByText("分期退款")).toBeInTheDocument();
  });

  it.each([false, true])("手机流水有订单链接时只准备代码，省流模式 %s", async saveData => {
    mockMobileLayout();
    const previous = Object.getOwnPropertyDescriptor(navigator, "connection");
    const warm = vi.spyOn(pagePrefetch, "warmLedgerModules").mockImplementation(() => {});
    onTestFinished(() => {
      warm.mockRestore();
      if (previous) Object.defineProperty(navigator, "connection", previous);
      else Reflect.deleteProperty(navigator, "connection");
    });
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData, effectiveType: "4g" } });
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([{ ...cashflows[0], order_id: 42, order_no: "HS0042" }]));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=cashflows"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    const link = await screen.findByRole("link", { name: "HS0042" });
    expect(warm).toHaveBeenCalledTimes(saveData ? 0 : 1);
    expect(ordersApi.ledgerRow).not.toHaveBeenCalled();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
    vi.mocked(ordersApi.ledgerRow).mockRejectedValueOnce(new Error("单行读取失败"));
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("详情读取失败"));
    warm.mockClear();
    await ui.click(link);
    expect(warm).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerRow).toHaveBeenCalledExactlyOnceWith(42);
    expect(ordersApi.executionDetail).toHaveBeenCalledExactlyOnceWith(42, { fresh: true, imagePreviews: true });
  });

  it("手机资金明细直接显示收支金额，展开后可查看流水备注", async () => {
    mockMobileLayout();
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], order_id: 42, order_no: "HS0042", note: "平台核账凭证", proof_files: [{ id: 81, file_name: "流水.mp4" }] },
    ]));
    renderLight(<MemoryRouter initialEntries={["/funds?tab=cashflows"]}><FinancePage /></MemoryRouter>, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const panel = screen.getByRole("tabpanel", { name: "资金明细" });
    const orderLink = await within(panel).findByRole("link", { name: "HS0042" });
    expect(orderLink).toHaveAttribute("href", "/business/ledger/42");
    const filter = within(panel).getByRole("button", { name: /^筛选/ });
    expect(within(panel).getByRole("searchbox", { name: "流水搜索" })).toBeVisible();
    expect(within(panel).queryAllByRole("button", { name: /^(本期|上期|全部)$/ })).toHaveLength(0);
    await ui.click(filter);
    for (const preset of ["本期", "上期", "全部"]) {
      expect(within(panel).getByRole("button", { name: preset })).toBeVisible();
    }
    await ui.click(filter);
    expect(within(panel).queryByRole("button", { name: "上期" })).not.toBeInTheDocument();
    const record = within(orderLink.closest("tr")!);
    expect(record.getByText("买入支出")).toBeVisible();
    expect(record.getByText("经营主池")).toBeVisible();
    expect(record.getByText("500.00").parentElement).toHaveTextContent("-¥500.00");
    expect(record.queryByText("ZC00001")).not.toBeInTheDocument();
    await ui.click(record.getByRole("button", { name: "展开详情" }));
    expect(record.getByText("ZC00001")).toBeVisible();
    expect(record.getByRole("button", { name: "复制流水号" })).toBeEnabled();
    expect(record.getByRole("button", { name: "复制关联订单号" })).toBeEnabled();
    expect(record.getByText("平台核账凭证")).toBeVisible();
    expect(record.getByText("支付凭证")).toBeVisible();
    expect(record.getByRole("button", { name: "播放凭证1" })).toBeEnabled();
    await ui.click(record.getByRole("button", { name: "收起详情" }));
    expect(record.queryByText("平台核账凭证")).not.toBeInTheDocument();
  });

  it("手机资金流水的收支符号和复制入口遵循隐藏列配置", async () => {
    mockMobileLayout();
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "CASHFLOW", label: "资金流水",
      columns: ["flow_no", "order_no", "direction", "pool_name"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })),
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const panel = within(screen.getByRole("tabpanel", { name: "资金明细" }));
    const row = await panel.findByRole("row", { name: /买入/ });
    expect(row).toHaveTextContent("¥500.00");
    expect(row).not.toHaveTextContent(/支出|[+-]¥|经营主池|HS0001/);
    await ui.click(within(row).getByRole("button", { name: "展开详情" }));
    expect(row).toHaveTextContent("回收成本");
    expect(row).not.toHaveTextContent(/ZC00001|HS0001|经营主池/);
    expect(within(row).queryByRole("button", { name: /复制/ })).not.toBeInTheDocument();
  });

  it("手机资金明细仅保留流水号时仍可直接复制", async () => {
    mockMobileLayout();
    restoreFinanceColumnsAfterTest();
    vi.mocked(listColumnsApi.all).mockResolvedValue([{
      code: "CASHFLOW", label: "资金流水",
      columns: ["ledger_type", "pool_name", "order_no", "occurred_on", "occurred_at", "category",
        "accounting_attribute", "direction", "amount", "proof_files", "source", "operator", "note"].map((key, sort_order) =>
        ({ key, label: key, locked: false, is_visible: false, sort_order })),
    }]);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = await screen.findByRole("row", { name: /ZC00001/ });
    expect(within(row).getByRole("button", { name: "复制流水号" })).toBeEnabled();
    expect(within(row).queryByRole("button", { name: "展开详情" })).not.toBeInTheDocument();
  });

  it("离开明细时未完成的旧请求不能覆盖重新进入后的流水", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof cashflowsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(
      cashflowPage([{ ...cashflows[1], flow_no: "FLOW-LATEST" }]),
    );
    renderLight(<><PeriodReadyProbe /><FinancePage /></>, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await screen.findByText("周期已就绪");
    await act(async () => { await new Promise<void>((resolve) => window.setTimeout(resolve, 0)); });
    expect(cashflowsApi.list).not.toHaveBeenCalled();
    try {
      await ui.click(screen.getByRole("tab", { name: "资金明细" }));
      await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledTimes(1));
      const previous = vi.mocked(cashflowsApi.list).mock.lastCall?.[1];
      expect(previous?.aborted).toBe(false);
      await ui.click(screen.getByRole("tab", { name: "总览" }));
      expect(previous?.aborted).toBe(true);
      await ui.click(screen.getByRole("tab", { name: "资金明细" }));
      expect(await screen.findByText("FLOW-LATEST")).toBeInTheDocument();
    } finally {
      await act(async () => { finishOld(cashflowPage(cashflows)); await oldRequest; });
    }
    expect(screen.getByText("FLOW-LATEST")).toBeInTheDocument();
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
  });

  it("再次进入明细时保留筛选并刷新流水", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([cashflows[1]]));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("SR00001");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from }), expect.any(AbortSignal)));
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[1], flow_no: "SR-LATEST" }], { total_in: "800.00", total_out: "0.00", count_in: 1, count_out: 0 }));

    await ui.click(screen.getByRole("tab", { name: "总览" }));
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(await screen.findByText("SR-LATEST")).toBeInTheDocument();
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("0 笔");
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from }), expect.any(AbortSignal));
  });

  const period = {
    period: null, startDay: 16, ready: true, error: null,
    retry: () => undefined, setPeriod: () => undefined, useCurrentPeriod: () => undefined,
    usePreviousPeriod: () => undefined, useAllPeriods: () => undefined,
  };

  it("写入期间打开明细，完成后仍刷新当前流水", async () => {
    const loadPools = vi.fn(async () => undefined);
    const { result, rerender } = renderHook(
      ({ visible }) => useFinanceResources(true, period, visible ? "cashflows" : "overview", loadPools),
      { initialProps: { visible: false } },
    );
    const refreshAfterWrite = result.current.load;
    rerender({ visible: true });
    await waitFor(() => expect(result.current.cashflow.cashflowsReady).toBe(true));
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([{ ...cashflows[1], flow_no: "AFTER-WRITE" }]));

    await act(async () => { await refreshAfterWrite(); });
    expect(loadPools).toHaveBeenCalledTimes(1);
    expect(result.current.cashflow.cashflows[0]?.flow_no).toBe("AFTER-WRITE");
  });

  it("从审计按流水号跨期查账，随后可按原业务周期筛选", async () => {
    const view = renderLight(<FinancePage initialFundsTab="cashflows" />, { user: "admin" });
    await screen.findByText("ZC00001");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from }), expect.any(AbortSignal)));
    view.rerender(<FinancePage active={false} />);
    vi.mocked(cashflowsApi.list).mockClear();
    view.rerender(<FinancePage initialFundsTab="cashflows" initialCashflowKeyword="ZC00001" />);
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      keyword: "ZC00001", direction: undefined, occurred_from: undefined, occurred_to: undefined, offset: 0,
    }), expect.any(AbortSignal)));
    expect(cashflowsApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    await ui.click(screen.getByRole("tab", { name: "工作室运营" }));
    expect(await screen.findByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      keyword: "ZC00001", occurred_from: previousReportPeriod().from,
    }), expect.any(AbortSignal)));
  });

  it("资金明细输入扩位的完整订单号立即查询", async () => {
    const { result } = renderHook(() => useCashflowResources(true, period));
    await waitFor(() => expect(result.current.cashflowsReady).toBe(true));
    vi.mocked(cashflowsApi.list).mockClear();
    act(() => result.current.setCashflowKeyword("HS10000"));
    expect(cashflowsApi.list).toHaveBeenCalledWith(expect.objectContaining({ keyword: "HS10000" }), expect.any(AbortSignal));
  });

  it("退出审计定位后清除旧编号，保留用户改写的搜索词", async () => {
    const { result, rerender } = renderHook(
      ({ keyword }: { keyword: string | undefined }) => useCashflowResources(true, period, keyword),
      { initialProps: { keyword: "ZC00001" as string | undefined } },
    );
    await waitFor(() => expect(result.current.cashflowsReady).toBe(true));
    vi.mocked(cashflowsApi.list).mockClear();
    rerender({ keyword: undefined });
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledTimes(1));
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined, offset: 0 }), expect.any(AbortSignal));
    rerender({ keyword: "SR00002" });
    act(() => result.current.setCashflowKeyword("手工搜索"));
    rerender({ keyword: undefined });
    expect(result.current.cashflowKeyword).toBe("手工搜索");
  });

  it("资金明细按页读取全部流水，筛选变化后回到第一页", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => {
      const row = params?.offset === 10 ? { ...cashflows[1], flow_no: "FLOW-PAGE-2" } : cashflows[0];
      return cashflowPage([row], { total: 2001, total_in: "5000.00", total_out: "100.00" });
    });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    vi.mocked(cashflowsApi.list).mockClear();
    await ui.click(screen.getByTitle("2"));
    expect(await screen.findByText("FLOW-PAGE-2")).toBeInTheDocument();
    expect(cashflowsApi.list).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cashflowsApi.list).mock.lastCall?.[1]?.aborted).toBe(false);
    expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), expect.any(AbortSignal));
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("5,000.00");
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from, offset: 0 }), expect.any(AbortSignal)));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
  });
  it("资金明细核对账户、订单、收支汇总、日期区间和只读入口", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([
      { ...cashflows[0], proof_files: [{ id: 81, file_name: "流水.mp4" }] },
      { ...cashflows[1], has_proof: false, proof_files: [] },
    ], { total_in: "800.00", total_out: "500.00" }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const row = (await screen.findByText("ZC00001")).closest("tr") as HTMLElement;
    const headers = screen.getAllByRole("columnheader");
    const proofIndex = headers.indexOf(screen.getByRole("columnheader", { name: "支付凭证" }));
    expect(headers[proofIndex - 1]).toHaveTextContent("金额");
    expect(row.querySelector(".ant-table-row-expand-icon")).toBeNull();
    await ui.click(within(row).getByRole("button", { name: "复制流水号" }));
    expect(await navigator.clipboard.readText()).toBe("ZC00001");
    await ui.click(within(row).getByRole("button", { name: "复制关联订单号" }));
    expect(await navigator.clipboard.readText()).toBe("HS0001");
    expect(within(row).getByText("500.00")).toHaveClass("ui-money--expense");
    expect(within(screen.getByText("SR00001").closest("tr")!).getByText("800.00")).toHaveClass("ui-money--income");
    expect(within(row).getByRole("button", { name: "播放凭证1" }).closest("td")).toBe(row.children[proofIndex]);
    expect(screen.getByText("SR00001").closest("tr")!.children[proofIndex]).toHaveTextContent("—");
    expect(within(row).queryByRole("button", { name: "HS0001" })).toBeNull();
    expect(screen.getAllByText("HS0001").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("总收入")).toBeInTheDocument();
    expect(screen.getByText("总支出")).toBeInTheDocument();
    expect(screen.getByText("回收成本")).toBeInTheDocument();
    expect(screen.getByText("回收收入")).toBeInTheDocument();
    expect(screen.getAllByText("800.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("500.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("columnheader", { name: "资金账户" })).toBeInTheDocument();
    expect(within(row).getByText("经营主池")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新增流水" })).toBeNull();

    expect(screen.queryByRole("button", { name: /^筛选/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "当前筛选条件" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("tabpanel", { name: "资金明细" })).getByPlaceholderText("开始日期")).toBeVisible();
    for (const name of ["流水资金账户", "流水方向", "流水账簿", "流水核算属性", "流水中类别筛选"]) {
      expect(screen.getByRole("combobox", { name })).toBeEnabled();
    }
    for (const name of ["本期", "上期", "全部"]) expect(screen.getByRole("button", { name })).toBeVisible();
  });

  it("流水支持按订单号、流水号或备注关键词筛选", async () => {
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => cashflowPage(
      params?.keyword
        ? cashflows.filter((row) => `${row.order_no ?? ""} ${row.flow_no} ${row.category}`.includes(params.keyword!))
        : cashflows,
      { total: params?.keyword ? 1 : cashflows.length, total_in: "800.00", total_out: "1000.00" },
    ));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const search = screen.getByLabelText("流水搜索");
    await ui.type(search, "SELL");
    await waitFor(() => expect(vi.mocked(cashflowsApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "SELL" }), expect.any(AbortSignal)));
    expect(screen.getByText("SR00001")).toBeInTheDocument();
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
    vi.mocked(cashflowsApi.list).mockClear();
    await ui.click(screen.getByRole("button", { name: "搜索流水" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenCalledWith(expect.objectContaining({ keyword: "SELL" }), expect.any(AbortSignal)));
  });

  it("资金中心卸载后不再下载上一会话的流水文件", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:old-flow");
    let finish!: (blob: Blob) => void;
    vi.mocked(cashflowsApi.exportCsv).mockReturnValueOnce(new Promise<Blob>((resolve) => { finish = resolve; }));
    const { result, unmount } = renderHook(() => useCashflowResources(false, { period: null } as never));
    try {
      let task!: Promise<void>;
      act(() => { task = result.current.exportCashflows(); });
      expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(1);
      unmount();
      finish(new Blob(["流水"]));
      await task;
      expect(url).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
      url.mockRestore();
    }
  });

  it("资金流水导出忽略切换账号前的响应，空文件提示失败并允许重试", async () => {
    const { result } = renderHook(() => useCashflowResources(false, { period: null } as never));
    await verifyFileExport(() => result.current.exportCashflows(), response => {
      vi.mocked(cashflowsApi.exportCsv).mockReturnValueOnce(response);
    });
    expect(result.current.cashflowExporting).toBe(false);
  });

  it("资金流水导出同帧触发只发送一次请求", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(cashflowsApi.exportCsv).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const { result } = renderHook(() => useCashflowResources(false, { period: null } as never));
    let first!: Promise<void>;
    act(() => { first = result.current.exportCashflows(); void result.current.exportCashflows(); });
    expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("导出失败")); await first; });
    vi.mocked(cashflowsApi.exportCsv).mockRejectedValueOnce(new Error("再次失败"));
    await act(async () => { await result.current.exportCashflows(); });
    expect(cashflowsApi.exportCsv).toHaveBeenCalledTimes(2);
  });

  it("资金流水导出使用当前日期和搜索条件", async () => {
    // 修复 #2：旧实现 exportCsv 漏传 keyword，筛关键词后导出的是全量。
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:flow");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.mocked(cashflowsApi.exportCsv).mockResolvedValue(new Blob(["csv"]));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    const previous = previousReportPeriod();
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("流水搜索"), "SELL{Enter}");
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "导出" })).toHaveClass("ui-export-button");
    await ui.click(screen.getByRole("button", { name: "导出" }));
    const query = vi.mocked(cashflowsApi.list).mock.lastCall?.[0];
    expect(query).toMatchObject({ keyword: "SELL", direction: "IN", occurred_from: previous.from, occurred_to: previous.to, sort_desc: false });
    const expected = { ...query };
    delete expected.limit;
    delete expected.offset;
    delete expected.include_proof_files;
    delete expected.include_proof_issues;
    await waitFor(() => expect(cashflowsApi.exportCsv).toHaveBeenCalledWith(expected));
  });

  it("流水分页时关键词筛选的合计取服务端全量汇总", async () => {
    // 当前页只有部分流水，关键词筛选后仍应使用服务端汇总而不是当页求和。
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => cashflowPage(
      params?.keyword ? [cashflows[1]] : cashflows,
      { total: 5000, total_in: "123456.78", total_out: "87654.32", count_in: 3200, count_out: 1800 },
    ));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await waitFor(() => expect(screen.getByText("总收入").parentElement).toHaveTextContent("123,456.78"));
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("87,654.32");
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("3200 笔");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("1800 笔");
    expect(within(screen.getByRole("tabpanel", { name: "资金明细" })).getByText("笔数").closest(".ui-stat")).toHaveTextContent("5000");
    await ui.type(screen.getByLabelText("流水搜索"), "SELL");
    await waitFor(() => expect(vi.mocked(cashflowsApi.list)).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "SELL" }), expect.any(AbortSignal)));
    // 本地已收窄到只剩 SELL 一条，但合计不得跟着塌成这一条的 800.00。
    expect(screen.queryByText("ZC00001")).not.toBeInTheDocument();
    expect((await screen.findByText("总收入")).parentElement).toHaveTextContent("123,456.78");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("87,654.32");
  });

});

describe("FinancePage：资金明细展示与筛选", () => {
  it("资金明细按账簿列区分业务资金与工作室运营", async () => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce(cashflowPage([
      cashflows[0],
      { ...cashflows[1], id: 3, category: "房租", direction: "OUT", amount: "200.00", ledger_type: "STUDIO", source_type: "MANUAL", source_id: null, source: "MANUAL" },
    ], { total_in: "800.00", total_out: "700.00" }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(screen.getByText("业务资金")).toBeInTheDocument();
    expect(screen.getAllByText("工作室运营").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("combobox", { name: "流水状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "流水资金性质" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "资金性质" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "操作" })).not.toBeInTheDocument();
    const studioRow = screen.getByText("房租").closest("tr")!;
    expect(within(studioRow).queryByRole("button", { name: "冲销" })).toBeNull();
  });

  it("资金流水加载期间统计显示占位，失败后显示不可用", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    const income = screen.getByText("总收入").parentElement as HTMLElement;
    expect(income).toHaveTextContent("-");
    expect(income).not.toHaveTextContent("不可用");
    await act(async () => fail(new Error("流水加载失败")));
    await waitFor(() => expect(income).toHaveTextContent("不可用"));
    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.getByRole("button", { name: "导出" })).toBeDisabled();
    expect(screen.queryByText("资金流水数据不可用，请点击“重新加载”。")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" }), expect.any(AbortSignal)));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出" })).toBeEnabled());
    expect(screen.queryByText("流水加载失败")).toBeNull();
  });

  it.each(["total_in", "total_out"] as const)("资金流水缺少 %s 时显示不可用并可重试", async (missing) => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce({
      ...cashflowPage(cashflows, { total_in: "800.00", total_out: "500.00" }),
      [missing]: undefined,
    } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));

    expect(await screen.findByText(/资金流水汇总数据不完整/)).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("不可用");
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("不可用");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("800.00");
  });

  it.each([{ total: -1 }, { items: undefined }])("资金流水分页数据无效时显示错误并可重试", async (invalid) => {
    vi.mocked(cashflowsApi.list).mockResolvedValueOnce({ ...cashflowPage(cashflows), ...invalid } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    expect(await screen.findByText(/资金流水数据不完整/)).toBeInTheDocument();
    expect(screen.getByText("总收入").parentElement).toHaveTextContent("不可用");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
  });

  it("切换流水日期请求失败时展示原因并按当前日期重试", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    vi.mocked(cashflowsApi.list).mockRejectedValueOnce(new Error("流水连接超时"));
    await ui.click(screen.getByRole("button", { name: "上期" }));
    expect(await screen.findByText(/流水连接超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    const previous = previousReportPeriod();
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previous.from, occurred_to: previous.to }), expect.any(AbortSignal)));
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    expect(screen.queryByText(/流水连接超时/)).toBeNull();
  });

  it("旧日期请求失败不会覆盖新日期的流水结果", async () => {
    let rejectOld!: (reason: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((_resolve, reject) => { rejectOld = reject; });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "资金明细" }));
    await screen.findByText("ZC00001");
    vi.mocked(cashflowsApi.list).mockReturnValueOnce(oldRequest);
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ occurred_from: previousReportPeriod().from }), expect.any(AbortSignal)));
    const previous = vi.mocked(cashflowsApi.list).mock.lastCall?.[1];
    expect(previous?.aborted).toBe(false);
    await ui.click(screen.getByRole("button", { name: "本期" }));
    expect(previous?.aborted).toBe(true);
    expect(await screen.findByText("ZC00001")).toBeInTheDocument();
    await act(async () => { rejectOld(new Error("旧请求失败")); await oldRequest.catch(() => undefined); });
    expect(screen.queryByText(/旧请求失败/)).toBeNull();
    expect(screen.getByText("ZC00001")).toBeInTheDocument();
  });

  it("修改收支筛选后列表和汇总自动同步", async () => {
    let finish!: (value: Awaited<ReturnType<typeof cashflowsApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof cashflowsApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(cashflowsApi.list).mockImplementation(async (params) => params?.direction === "IN"
      ? pending
      : cashflowPage(cashflows, { total_in: "800.00", total_out: "500.00" }));
    mockMobileLayout();
    renderLight(<MemoryRouter><FinancePage initialFundsTab="cashflows" /></MemoryRouter>, { user: "admin" });
    await screen.findByText("买入支出");
    expect(screen.queryByRole("button", { name: "查询" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: /^筛选/ }));
    await ui.click(screen.getByRole("combobox", { name: "流水方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(cashflowsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "IN" }), expect.any(AbortSignal)));
    expect(screen.getByRole("button", { name: "导出" })).toBeDisabled();
    await act(async () => { finish(cashflowPage([cashflows[1]], { total_in: "800.00", total_out: "0.00", count_in: 1, count_out: 0 })); await pending; });
    expect(await screen.findByText("800.00", { selector: "td *" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
    expect(screen.queryByText("买入支出")).toBeNull();
    expect(screen.getByText("总支出").parentElement).toHaveTextContent("0.00");
  });

});

it("仅有订单登记权限时回看服务端筛出的本人凭证，忽略预载文件", async () => {
  const session = sessions.useSession;
  const access = vi.spyOn(sessions, "useSession").mockImplementation(() => ({ ...session(), can: key => key === "order.event.post" }));
  const proofs = vi.spyOn(attachmentsApi, "proofs").mockResolvedValue([
    { id: 84, file_name: "本人.mp4" } as Awaited<ReturnType<typeof attachmentsApi.proofs>>[number],
  ]);
  onTestFinished(() => { access.mockRestore(); proofs.mockRestore(); });
  renderLight(<CashflowProof number="ZC00084" order files={[{ id: 85, file_name: "他人.mp4" }]} />, { user: "admin" });
  expect(await screen.findByTitle("本人.mp4")).toBeEnabled();
  expect(screen.queryByTitle("他人.mp4")).toBeNull();
  expect(proofs).toHaveBeenCalledWith("cashflow", "ZC00084");
});

it("单击放大的流水凭证返回缩略图，拖动不关闭", async () => {
  const ui = userEvent.setup();
  vi.mocked(attachmentsApi.download).mockResolvedValueOnce(new Blob());
  const original = URL;
  vi.stubGlobal("URL", class extends original {
    static createObjectURL() { return "blob:proof"; }
    static revokeObjectURL() {}
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  renderLight(<CashflowProof number="ZC00084" files={[{ id: 84, file_name: "凭证.png" }]} />, { user: "admin" });
  const button = screen.getByTitle("凭证.png");
  await ui.click(button);
  const image = await waitFor(() => {
    const node = document.querySelector(".ant-image-preview-img");
    expect(node).toBeVisible();
    return node!;
  });
  await ui.pointer([{ target: image, keys: "[MouseLeft>]", coords: { clientX: 10 } },
    { target: image, coords: { clientX: 60 } }, { keys: "[/MouseLeft]" }]);
  expect(image).toBeVisible();
  await ui.click(image);
  expect(image).not.toBeInTheDocument();
  expect(button).toHaveFocus();
});
