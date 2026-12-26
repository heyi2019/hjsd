import { installmentListFixture, installments, withBackendActions } from "@fixtures/business/installments/installmentsPanelSetup";
import { useListConfigStatus } from "@/shared/lib/listColumns";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { installmentTotals } from "@fixtures/shared/api/api-responses";
import { InstallmentsPanel } from "@/business/installments/InstallmentsPanel";
import { BusinessSearch } from "@/business/shared/businessSearch";
import { useContractTableController } from "@/business/installments/contracts/useContractTableController";
import { ContractFollowups } from "@/business/installments/contracts/ContractFollowups";
import type { CollectionFollowup, Installment } from "@/shared/api/types/installments";

import { installmentsApi } from "@/shared/api/installments.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import * as session from "@/shared/state/session";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { pageResponse } from "@fixtures/shared/api/api-responses";
import { setAntdDateRange } from "@fixtures/shared/ui/antdRange";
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

describe("分期合约催收跟进", () => {
  const [contract] = withBackendActions(installments);
  const first: CollectionFollowup = {
    id: 101, note: "原跟进", employee: "甲", result: "已联系", created_at: "2026-10-01T09:00:00",
  };
  const next = { ...first, id: 102, note: "新增跟进" };
  const history = vi.mocked(installmentsApi.followups);
  const add = vi.mocked(installmentsApi.addFollowup);
  const ui = userEvent.setup({ pointerEventsCheck: 0 });

  async function fillDraft(scope: ReturnType<typeof within>) {
    await ui.click(await scope.findByRole("button", { name: "登记跟进" }));
    await ui.click(scope.getByRole("combobox"));
    await ui.click(await screen.findByText("已联系", { selector: ".ant-select-item-option-content" }));
    await ui.type(scope.getByLabelText("沟通备注"), "新增跟进");
    return scope.getByRole("button", { name: "保存跟进" });
  }

  it("详情保存后同步同合约展开行，再展开时读取其他人的新记录", async () => {
    let rows = [first];
    let resolveFirst!: (records: CollectionFollowup[]) => void;
    history.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; })).mockImplementation(async () => rows);
    add.mockImplementationOnce(async () => {
      rows = [next, first];
      return next;
    });
    renderLight(<>
      <section aria-label="展开行"><ContractFollowups contract={contract} /></section>
      <section aria-label="合约详情"><ContractFollowups contract={contract} /></section>
    </>, { user: "admin" });
    const list = within(screen.getByLabelText("展开行"));
    const detail = within(screen.getByLabelText("合约详情"));
    await ui.click(list.getByText("催收跟进"));
    await ui.click(detail.getByText("催收跟进"));
    expect(history).toHaveBeenCalledTimes(1);
    await act(async () => resolveFirst(rows));
    expect(await list.findByText("原跟进")).toBeVisible();
    await ui.click(await fillDraft(detail));
    expect(await list.findByText("新增跟进")).toBeVisible();
    expect(await detail.findByText("新增跟进")).toBeVisible();
    expect(history).toHaveBeenCalledTimes(2);
    await ui.click(list.getByText("催收跟进"));
    rows = [{ ...first, id: 103, note: "其他人的新跟进", is_mine: false }, ...rows];
    await ui.click(list.getByText("催收跟进"));
    expect(await list.findByText("其他人的新跟进")).toBeVisible();
  });

  it("快速收起再展开时较慢的旧跟进请求不能覆盖最新记录", async () => {
    let resolveOld!: (rows: CollectionFollowup[]) => void;
    history.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue([next]);
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    const toggle = screen.getByText("催收跟进");
    await ui.click(toggle);
    expect(await screen.findByText("正在加载跟进记录…")).toBeVisible();
    await ui.click(toggle);
    await ui.click(toggle);
    expect(await screen.findByText("新增跟进")).toBeVisible();
    await act(async () => { resolveOld([first]); });
    expect(screen.getByText("新增跟进")).toBeVisible();
    expect(screen.queryByText("原跟进")).toBeNull();
  });

  it("保存冲突自动读取最新跟进，读取失败保留草稿并阻止旧记录重试，恢复后换键提交", async () => {
    history.mockResolvedValueOnce([first]).mockRejectedValueOnce(new Error("跟进刷新失败")).mockResolvedValue([next, first]);
    add.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: "ORDER_STATUS_CONFLICT", message: "跟进记录已更新" } } })
      .mockRejectedValueOnce(new Error("本次提交未成功"))
      .mockResolvedValueOnce({ ...next, id: 103 });
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    await ui.click(screen.getByText("催收跟进"));
    const save = await fillDraft(screen);
    await ui.click(save);
    expect(await screen.findByText("跟进刷新失败")).toBeVisible();
    expect(save).toBeDisabled();
    expect(screen.getByLabelText("沟通备注")).toHaveValue("新增跟进");
    await ui.click(screen.getByRole("button", { name: "重新加载跟进记录" }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(add).toHaveBeenCalledTimes(1);
    await ui.click(save);
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(add.mock.calls.map(([, payload]) => payload.previous_id)).toEqual([101, 102]);
    expect(add.mock.calls[1][1].note).toBe("新增跟进");
    expect(add.mock.calls[1][2]).not.toBe(add.mock.calls[0][2]);
    expect(await screen.findByText("本次提交未成功")).toBeVisible();
    await ui.click(save);
    await waitFor(() => expect(add).toHaveBeenCalledTimes(3));
    expect(add.mock.calls[2][2]).toBe(add.mock.calls[1][2]);
  });

  it("新增承诺扣除其他人的未履约余额，超额时不提交", async () => {
    history.mockResolvedValueOnce([{ ...first, result: "承诺还款", is_mine: false,
      promised_on: "2026-10-02", promised_amount: "80.00",
      fulfillment: { status: "已失约", remaining: "50.01", paid: "29.99", late: false },
    }]);
    renderLight(<ContractFollowups contract={{ ...contract, remaining_receivable: "100.00" }} />, { user: "admin" });
    await ui.click(screen.getByText("催收跟进"));
    await ui.click(await screen.findByRole("button", { name: "登记跟进" }));
    await ui.click(screen.getByRole("combobox"));
    await ui.click(await screen.findByText("承诺还款", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText("可承诺金额 ¥49.99")).toBeVisible();
    const field = screen.getByLabelText("承诺金额");
    await ui.type(field, "50");
    expect(await screen.findByText("承诺金额不能超过 ¥49.99")).toBeVisible();
    expect(add).not.toHaveBeenCalled();
    await ui.clear(field);
    await ui.type(field, "49.99");
    await waitFor(() => expect(screen.queryByText("承诺金额不能超过 ¥49.99")).toBeNull());
  });

  it("重新展开时跟进金额变化需先核对，原承诺已处理时禁止再次约期", async () => {
    const source: CollectionFollowup = {
      ...first, result: "承诺还款", promised_on: "2026-10-02", promised_amount: "80.00",
      fulfillment: { status: "已失约", remaining: "80.00", paid: "0.00", late: false },
    };
    history.mockResolvedValueOnce([source])
      .mockResolvedValueOnce([{ ...source, fulfillment: { status: "已失约", remaining: "50.00", paid: "30.00", late: false } }])
      .mockResolvedValue([{ ...source, fulfillment: { status: "已履约", remaining: "0.00", paid: "80.00", late: true } }]);
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    const toggle = screen.getByText("催收跟进");
    await ui.click(toggle);
    await ui.click(await screen.findByRole("button", { name: "重新约期" }));
    await ui.type(screen.getByLabelText("沟通备注"), "客户约期");
    const save = screen.getByRole("button", { name: "确认重新约期" });
    await ui.click(toggle);
    await ui.click(toggle);
    const confirm = await screen.findByRole("button", { name: /使用最新金额/ });
    expect(save).toBeDisabled();
    expect(confirm).toHaveTextContent("50.00");
    await ui.click(confirm);
    expect(save).toBeEnabled();
    expect(screen.getByLabelText("沟通备注")).toHaveValue("客户约期");
    await ui.click(toggle);
    await ui.click(toggle);
    expect(await screen.findByText("已履约")).toBeVisible();
    expect(save).toBeDisabled();
    expect(add).not.toHaveBeenCalled();
  });
});


/**
 * 测试替身：模拟后端 action_availability 下发 available_actions（口径与后端纯函数一致，
 * 已穷举对拍）。生产前端只回显、不判定；这里按最终 status/dispositions/schedules
 * 重新计算，避免各处 spread 覆盖 status 后动作与状态失配。
 */

describe("InstallmentsPanel：分期合约", () => {
  it("手机回款进度按实际已收计算，差一分不显示收齐，零应收不显示进度", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const payments = [
      ["0.00", "900.00"], ["100.00", "900.00"], ["899.99", "900.00"],
      ["900.00", "900.00"], ["0.00", "0.00"],
    ];
    installmentListFixture.mockResolvedValueOnce(withBackendActions(payments.map(([paid_amount, total_receivable], index) => ({
      ...installments[0], id: index + 1, inst_no: `HS000${index + 1}-INS01`, paid_amount, total_receivable,
      remaining_receivable: "0.00",
    }))));
    renderLight(<MemoryRouter initialEntries={["/business/collections"]}><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    for (const [index, expected] of ["0", "11", "99", "100", null].entries()) {
      const row = screen.getByText(`HS000${index + 1}-INS01`).closest<HTMLElement>(".contract-h5-row")!;
      const bar = within(row).queryByRole("progressbar", { name: "回款进度" });
      if (expected === null) expect(bar).toBeNull();
      else expect(bar).toHaveAttribute("value", expected);
    }
  });

  it("手机点击还款客户直接进入客户详情", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    installmentListFixture.mockResolvedValue(withBackendActions([{ ...installments[0], order: { ...installments[0].order, party_customers: [{ id: 21, name: "还款客户甲" }] } }]));
    function CurrentPath() { return <span data-testid="current-path">{useLocation().pathname}</span>; }
    renderLight(<MemoryRouter initialEntries={["/business/collections"]}><InstallmentsPanel /><CurrentPath /></MemoryRouter>, { user: "admin" });
    const customer = await screen.findByRole("link", { name: "还款客户甲" });
    expect(customer).toHaveAttribute("href", "/customers/profiles/21");
    expect(customer.closest("button")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "HS0001-INS01" }));
    await userEvent.click(await screen.findByRole("button", { name: "返回分期与回款" }));
    await userEvent.click(await screen.findByRole("link", { name: "还款客户甲" }));
    expect(screen.getByTestId("current-path")).toHaveTextContent("/customers/profiles/21");
    expect(screen.queryByRole("button", { name: "返回分期与回款" })).toBeNull();
  });
  it("手机查看分期合约、刷新详情并返回合约列表", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    const view = (key: number) => (
      <MemoryRouter initialEntries={["/business/collections"]}><InstallmentsPanel refreshKey={key} /></MemoryRouter>
    );
    // 首付加 20 期，最后一期曾需要翻页才能看到。
    const schedules = Array.from({ length: 21 }, (_, period_no) => ({
      id: period_no + 1, installment_id: 1, period_no,
      due_on: new Date(Date.UTC(2026, 9 + period_no, 1)).toISOString().slice(0, 10),
      due_amount: period_no ? "50.00" : "100.00", received_amount: period_no ? "0.00" : "100.00",
      status: period_no ? "PENDING" : "PAID",
    }));
    installmentListFixture.mockResolvedValueOnce(withBackendActions([{
      ...installments[0], periods: 20, principal: "1100.00", total_receivable: "1100.00",
      paid_amount: "100.00", remaining_receivable: "1000.00",
      overdue_days: 35, overdue_remaining: "69.70",
      next_payment: { period_no: 1, due_on: schedules[1].due_on, remaining_amount: "50.00", is_overdue: true },
      schedules: schedules.map(s => ({
        ...s, status: [1, 2].includes(s.period_no) ? "OVERDUE" : s.status,
        ...(s.period_no === 2 ? { received_amount: "20.20", waived_amount: "10.10" } : {}),
      })),
    }]));
    const panel = renderLight(view(0), { user: "admin" });
    expect((await screen.findByText("第1期逾期未收")).parentElement).toHaveTextContent("50.00");
    expect(screen.getByText("累计逾期未收").parentElement).toHaveTextContent("69.70");
    expect(screen.getByText("逾期天数").parentElement).toHaveTextContent("35 天");
    await userEvent.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    expect(within(drawer).getByRole("heading", { name: "合约详情" })).toBeVisible();
    expect(within(drawer).getByRole("button", { name: "返回分期与回款" })).toBeVisible();
    expect(within(drawer).getByText("首付", { selector: "dd" })).toBeVisible();
    expect(within(drawer).getByText("第 20 期")).toBeVisible();
    const secondPeriod = within(drawer).getByText("第 2 期").closest(".h5-record")!;
    expect(secondPeriod.querySelector('[data-field-key="remaining_amount"]')).toHaveTextContent("本期未收19.70");
    expect(within(drawer).getByText("第1期逾期未收").parentElement).toHaveTextContent("50.00");
    expect(within(drawer).queryByRole("button", { name: "下一页" })).toBeNull();
    installmentListFixture.mockRejectedValueOnce(new Error("刷新失败"));
    panel.rerender(view(1));
    expect(await within(drawer).findByText("合约详情加载失败")).toBeVisible();
    expect(within(drawer).queryByText("剩余应收")).toBeNull();
    await userEvent.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("HS0001-INS01")).toBeVisible();
    installmentListFixture.mockResolvedValueOnce([]);
    panel.rerender(view(2));
    await waitFor(() => expect(within(drawer).getByText("当前列表中未找到该合约")).toBeVisible());
    await userEvent.click(within(drawer).getByRole("button", { name: "返回分期与回款" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("电脑从合约号看合约，从订单号查看原单后保留搜索", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions(Array.from({ length: 11 }, (_, index) => ({
      ...installments[0], id: index + 1, inst_no: `HS0001-INS${String(index + 1).padStart(2, "0")}`,
    }))));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    const search = screen.getByPlaceholderText("合约编号或订单编号");
    await userEvent.type(search, "HS0001{enter}");
    await userEvent.click(await screen.findByTitle("2"));
    const number = await screen.findByRole("button", { name: "HS0001-INS01" });
    expect(screen.queryByRole("columnheader", { name: "详情" })).toBeNull();
    await userEvent.click(number);
    const contract = await screen.findByRole("dialog", { name: /合约详情/ });
    await userEvent.click(within(contract).getByRole("button", { name: "关闭" }));
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("订单未绑定账号"));
    vi.mocked(ordersApi.get).mockRejectedValueOnce(new Error("订单读取失败"));
    await userEvent.click(within(number.closest("tr")!).getByRole("button", { name: "HS-2026-0010" }));
    const order = await screen.findByRole("dialog", { name: "订单详情" });
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(10, expect.objectContaining({ fresh: true }));
    await userEvent.click(order.querySelector("button.ant-modal-close")!);
    expect(search).toHaveValue("HS0001");
    expect(number).toBeVisible();
    expect(screen.getByTitle("2")).toHaveClass("ant-pagination-item-active");
  });
  it("电脑隐藏合约号时仍可从查看入口打开合约", async () => {
    vi.mocked(listColumnsApi.all).mockResolvedValueOnce([{ code: "INSTALLMENT", columns: [
      { key: "inst_no", label: "合约号", is_visible: false, sort_order: 0 },
    ] }] as never);
    const panel = renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    const config = renderHook(useListConfigStatus);
    try {
      await userEvent.click((await screen.findAllByRole("button", { name: "查看" }))[0]);
      expect(await screen.findByRole("dialog", { name: "合约详情" })).toBeVisible();
    } finally {
      panel.unmount();
      vi.mocked(listColumnsApi.all).mockResolvedValueOnce([]);
      await act(async () => config.result.current.retry());
      config.unmount();
    }
  });
  it("还款客户可打开对应客户详情", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{ ...installments[0], order: { ...installments[0].order, party_name: "还款客户甲", party_customers: [{ id: 21, name: "还款客户甲" }] } }]));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    expect(await screen.findByRole("link", { name: "还款客户甲" })).toHaveAttribute("href", "/customers?customer_id=21");
  });
  it.each([false, true])("状态筛选无结果时清空后恢复合约，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: mobile && query.includes("max-width: 640px") }));
    installmentListFixture.mockImplementation(async (params) => params?.status ? [] : withBackendActions(installments));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    await userEvent.click(screen.getByRole("button", { name: /逾期合约/ }));
    expect(await screen.findByText(mobile ? "没有符合条件的分期合约" : "没有符合条件的分期合约，请调整筛选条件")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "清空分期筛选条件" }));
    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
  });
  it("分期页面卸载后旧刷新回调不再发出请求", async () => {
    let reload!: () => Promise<void>;
    function Probe() {
      const controller = useContractTableController({ contractType: "STOCK_SALE", reloadKey: 0 });
      reload = controller.load;
      return null;
    }
    const view = renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(installmentsApi.totals).toHaveBeenCalled());
    const pageCalls = vi.mocked(installmentsApi.page).mock.calls.length;
    const totalCalls = vi.mocked(installmentsApi.totals).mock.calls.length;
    view.unmount();
    await act(async () => { await reload(); });
    expect(installmentsApi.page).toHaveBeenCalledTimes(pageCalls);
    expect(installmentsApi.totals).toHaveBeenCalledTimes(totalCalls);
  });
  it("分期分页总数异常时显示错误并能重试", async () => {
    vi.mocked(installmentsApi.page).mockResolvedValueOnce({ items: [], total: -1 } as never);
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    expect(await screen.findByText("分期列表数据不完整，请重新加载")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
  });
  it.each([false, true])("手机模式 %s 点击逾期合约原地筛选并可清除", async (mobile) => {
    if (mobile) {
      const media = window.matchMedia("(max-width: 640px)");
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media) }));
    }
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    for (const [label, status] of [["今日应收", "DUE_TODAY"], ["未来3天到期", "DUE_SOON"]]) {
      await user.click(await screen.findByRole("button", { name: new RegExp(label) }));
      await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ status, offset: 0 })));
      expect(screen.getByText(`回款时间：${label}`)).toBeVisible();
    }
    await user.click(await screen.findByRole("button", { name: /逾期合约/ }));
    await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OVERDUE", offset: 0 })));
    expect(screen.getByText("合约状态：逾期")).toBeVisible();
    expect(screen.queryByRole("button", { name: /合约数/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /总应收/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /已收合计/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "清除状态筛选" }));
    await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ status: undefined })));
  });
  it("违约动作记录使用登记违约名称", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "DEFAULT", operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    expect(await screen.findByRole("combobox", { name: "编辑登记违约操作人" })).toBeInTheDocument();
  });
  it("员工目录失败不被列表成功覆盖，可单独重试", async () => {
    let finishList!: (rows: Installment[]) => void;
    const pendingList = new Promise<Installment[]>((resolve) => { finishList = resolve; });
    installmentListFixture.mockReturnValueOnce(pendingList);
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("目录暂不可用"));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("员工目录加载失败");
    await act(async () => finishList(withBackendActions(installments)));
    await screen.findByText("HS0001-INS01");
    expect(error).toBeVisible();
    await userEvent.click(within(error).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/员工目录加载失败/)).not.toBeInTheDocument());
    expect(installmentListFixture).toHaveBeenCalledTimes(1);
  });

  it.each([
    { grants: [], flow: false, editable: false },
    { grants: ["order.event.post", "order.cancel"], flow: true, editable: false },
    { grants: ["installment.cancel"], flow: false, editable: false },
    { grants: ["finance.order.event.post", "installment.cancel"], flow: true, editable: true },
  ])("分期操作人按订单更新和终止过账权限分别开放 $grants", async ({ grants, flow, editable }) => {
    const permissions = new Set(["order.update", "installment.read", ...grants]);
    const useSession = session.useSession;
    const spy = vi.spyOn(session, "useSession").mockImplementation(() => ({
      ...useSession(), can: permission => permissions.has(permission),
    }));
    try {
      const operation = { operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" };
      installmentListFixture.mockResolvedValue(withBackendActions([{
        ...installments[0], operation_operators: [
          { ...operation, operation_key: "CREATE" },
          { ...operation, operation_key: "CANCEL", ...(flow ? { direction: "OUT" as const, flow_no: "ZC12345" } : {}) },
        ],
      }]));
      renderLight(<InstallmentsPanel />, { user: "admin" });
      const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
      await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
      const create = await screen.findByRole("combobox", { name: "编辑建单操作人" });
      await waitFor(() => expect(create).toBeEnabled());
      expect(employeesApi.list).toHaveBeenCalled();
      expect(Boolean(screen.queryByRole("combobox", { name: "编辑终止操作人" }))).toBe(editable);
    } finally {
      spy.mockRestore();
    }
  });

  it("没有订单更新权限时，动作操作人只读", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    renderLight(<InstallmentsPanel />, { user: "finance" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    const record = within((await screen.findByText("建单", { exact: true })).closest("tr")!);
    expect(await record.findByText("管理员")).toBeVisible();
    expect(record.queryByRole("combobox")).toBeNull();
  });

  it("收款操作人显示期号和流水，历史汇总明确标识", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
      { id: 2, username: "former", display_name: "原经办人", is_active: false },
    ]);
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [
        { operation_key: "WAIVE:0:81", period_no: 0, operator_user_ids: [1], occurred_at: "2026-10-01T09:29:00" },
        { operation_key: "RESELL:history:81", historical_action: true, audit_actor: "王一", operator_user_ids: [], occurred_at: "2026-10-01T09:29:00" },
        { operation_key: "PAY:0:SR00002", period_no: 0, flow_no: "SR00002", amount: "123.45", direction: "IN", pool_name: "回款账户", note: "首笔收款", historical_summary: false, operator_user_ids: [1], occurred_at: "2026-10-01T09:30:00" },
        { operation_key: "PAY:1:SR00001", period_no: 1, flow_no: "SR00001", historical_summary: false, operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" },
        { operation_key: "PAY:1:SR00003", period_no: 1, flow_no: "SR00003", is_reversed: true, amount: "15.00", direction: "IN", form_extra: { receipt: "原收款附言" }, operator_user_ids: [1], occurred_at: "2026-10-01T10:30:00" },
        { operation_key: "PAY:987", period_no: 2, flow_no: null, historical_summary: true, operator_user_ids: [2], occurred_at: "2026-10-01T11:00:00" },
        { operation_key: "SETTLE:history:99", historical_action: true, operator_user_ids: [1], occurred_at: "2026-10-01T11:01:00", form_extra: { voucher: "首次结清凭据" } },
        { operation_key: "DEFAULT", operator_user_ids: [1], occurred_at: "2026-10-01T12:01:00", form_extra: { voucher: "原违约凭据" } },
      ],
    }]));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    expect(await screen.findByRole("combobox", { name: "编辑减免（首付）操作人" })).toBeEnabled();
    const receipt = within((await screen.findByText("SR00002")).closest("tr")!);
    for (const value of ["首付", "收款", "收入", "123.45", "回款账户", "首笔收款"]) {
      expect(receipt.getByText(value)).toBeVisible();
    }
    expect(within(screen.getByText("转售").closest("tr")!).getByText("登记人：王一")).toBeVisible();
    expect(screen.getByText("2026-10-01 09:30")).toBeVisible();
    expect(within(screen.getByText("SR00001").closest("tr")!).getByText("第 1 期")).toBeVisible();
    const reversed = within(screen.getByText("SR00003").closest("tr")!);
    expect(reversed.getByText("已冲销")).toBeVisible();
    expect(reversed.queryByText("收入")).toBeNull();
    expect(reversed.getByText(/原收款附言/)).toBeVisible();
    expect(reversed.queryByRole("combobox")).toBeNull();
    const oldSettlement = within(screen.getByText("提前结清（历史）").closest("tr")!);
    expect(oldSettlement.queryByRole("combobox")).toBeNull();
    expect(oldSettlement.getByText(/首次结清凭据/)).toBeVisible();
    expect(within(screen.getByText("登记违约", { selector: "td" }).closest("tr")!).getByText(/原违约凭据/)).toBeVisible();
    expect(within(screen.getByText("历史汇总").closest("tr")!).getByText("第 2 期")).toBeVisible();
    expect(within(screen.getByText("历史汇总").closest("tr")!).queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/历史汇总无法确定对应的单笔流水/)).toBeVisible();
    expect(screen.getByText("原经办人")).toBeVisible();
    expect(screen.queryByText("收款（987）")).not.toBeInTheDocument();
  });

  it("员工目录刷新期间暂停修改分期操作人", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    const selector = await screen.findByRole("combobox", { name: "编辑建单操作人" });
    await waitFor(() => expect(selector).toBeEnabled());
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockReturnValueOnce(pending);
    act(() => notifyReferenceDataChanged("employees"));
    await waitFor(() => expect(selector).toBeDisabled());
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(selector).toBeEnabled());
  });

  it("操作人保存期间禁止重复修改，完成刷新后再允许操作", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
      { id: 2, username: "other", display_name: "协作人员", is_active: true },
    ]);
    let finish!: (value: Installment) => void;
    vi.mocked(installmentsApi.updateOperationOperators).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    const select = await screen.findByRole("combobox", { name: "编辑建单操作人" });
    await userEvent.click(select);
    await userEvent.click(await screen.findByText("协作人员", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(installmentsApi.updateOperationOperators).toHaveBeenCalledTimes(1));
    expect(select).toBeDisabled();
    const totalsCalls = vi.mocked(installmentsApi.totals).mock.calls.length;
    const listCalls = installmentListFixture.mock.calls.length;
    await act(async () => finish(withBackendActions(installments)[0]));
    await waitFor(() => expect(select).toBeEnabled());
    expect(installmentListFixture).toHaveBeenCalledTimes(listCalls + 1);
    expect(installmentsApi.totals).toHaveBeenCalledTimes(totalsCalls);
  });
  it("同一合约修改交付操作人后仍可定位并重试失败的建单修改", async () => {
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: ["CREATE", "DELIVER"].map(operation_key => ({
        operation_key, operator_user_ids: [1, 2], occurred_at: "2026-10-01T10:00:00",
      })),
    }]));
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
      { id: 2, username: "other", display_name: "协作人员", is_active: true },
    ]);
    vi.mocked(installmentsApi.updateOperationOperators)
      .mockRejectedValueOnce(new Error("建单修改失败"))
      .mockResolvedValue(withBackendActions(installments)[0]);
    renderLight(<InstallmentsPanel />, { user: "admin" });
    const row = (await screen.findByText("HS0001-INS01")).closest("tr") as HTMLElement;
    await userEvent.click(row.querySelector(".ant-table-row-expand-icon") as HTMLElement);
    const removeOperator = async (action: string) => {
      const input = await screen.findByRole("combobox", { name: `编辑${action}操作人` });
      const cell = input.closest("td")!;
      await userEvent.click(cell.querySelector<HTMLElement>(".ant-select-selection-item-remove")!);
      await waitFor(() => expect(input).toBeEnabled());
    };
    await removeOperator("建单");
    expect(await screen.findByText("建单修改失败")).toBeVisible();
    await removeOperator("交付");
    expect(vi.mocked(installmentsApi.updateOperationOperators).mock.calls.map(call => call[1])).toEqual(["CREATE", "DELIVER"]);
    const creation = screen.getByRole("combobox", { name: "编辑建单操作人" }).closest("tr")!;
    expect(within(creation).getByRole("alert")).toHaveTextContent("建单修改失败");
    await removeOperator("建单");
    expect(screen.queryByText("建单修改失败")).toBeNull();
    expect(vi.mocked(installmentsApi.updateOperationOperators).mock.calls.map(call => call[1])).toEqual(["CREATE", "DELIVER", "CREATE"]);
  });

  it("手机在合约详情编辑建单操作人并核对保存结果", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
      { id: 2, username: "other", display_name: "协作人员", is_active: true },
    ]);
    vi.mocked(installmentsApi.updateOperationOperators).mockRejectedValueOnce(new Error("操作人保存失败"));
    renderLight(<MemoryRouter><InstallmentsPanel /></MemoryRouter>, { user: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: "HS0001-INS01" }));
    const drawer = await screen.findByRole("dialog", { name: "合约详情" });
    const picker = within(drawer).getByRole("combobox", { name: "编辑建单操作人" });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    await userEvent.click(await screen.findByText("协作人员", { selector: ".ant-select-item-option-content" }));
    expect(await within(drawer).findByRole("alert")).toHaveTextContent("操作人保存失败");
    vi.mocked(installmentsApi.updateOperationOperators).mockResolvedValueOnce({} as never);
    installmentListFixture.mockResolvedValue(withBackendActions([{
      ...installments[0], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1, 2], occurred_at: "2026-10-01T10:00:00" }],
    }]));
    if (picker.getAttribute("aria-expanded") !== "true") await userEvent.click(picker);
    await userEvent.click(await screen.findByText("协作人员", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(installmentsApi.updateOperationOperators).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(picker.closest(".ant-select")).toHaveTextContent("管理员、协作人员"));
    expect(within(drawer).queryByRole("alert")).toBeNull();
    vi.restoreAllMocks();
  });
  it("切换时序后列表加载失败，不显示旧筛选结果，并支持重试", async () => {
    renderLight(<InstallmentsPanel />, { user: "admin" });
    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
    installmentListFixture.mockRejectedValueOnce(new Error("列表请求失败"));
    await userEvent.click(screen.getByRole("button", { name: "最旧在前" }));
    expect(await screen.findByText(/列表请求失败/)).toBeVisible();
    expect(screen.queryByText("HS0001-INS01")).not.toBeInTheDocument();
    expect(screen.queryByText("分期合约数据不可用，请点击重新加载")).not.toBeInTheDocument();
    const calls = vi.mocked(installmentsApi.totals).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
    expect(screen.queryByText("分期合约数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(vi.mocked(installmentsApi.totals)).toHaveBeenCalledTimes(calls);
  });

  it("分期合约按页加载并可切换第二页", async () => {
    const rows = Array.from({ length: 11 }, (_, index) => ({
      ...installments[0], id: index + 1, inst_no: `INS-${index + 1}`,
    }));
    let finishTotals!: (value: ReturnType<typeof installmentTotals>) => void;
    const pendingTotals = new Promise<ReturnType<typeof installmentTotals>>((resolve) => { finishTotals = resolve; });
    vi.mocked(installmentsApi.totals).mockReturnValueOnce(pendingTotals);
    installmentListFixture.mockResolvedValue(withBackendActions(rows));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    expect(await screen.findByText("INS-11")).toBeVisible();
    await userEvent.click(screen.getByTitle("2"));
    expect(await screen.findByText("INS-1")).toBeVisible();
    expect(screen.queryByText("INS-11")).not.toBeInTheDocument();
    expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10, sort_desc: true }));
    expect(installmentsApi.totals).toHaveBeenCalledTimes(1);
    await act(async () => { finishTotals(installmentTotals({ total_count: 11 })); await pendingTotals; });
    expect(screen.getByText("合约数").closest(".ui-stat")).toHaveTextContent("11");
    await userEvent.click(screen.getByRole("button", { name: "最旧在前" }));
    await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, sort_desc: false })));
    expect(await screen.findByText("INS-1")).toBeVisible();
  });

  it("分期页隐藏后忽略未完成请求并在返回时刷新", async () => {
    let finish!: (value: Installment[]) => void;
    const pending = new Promise<Installment[]>((resolve) => { finish = resolve; });
    installmentListFixture.mockReturnValueOnce(pending);
    const view = renderLight(<InstallmentsPanel />, { user: "admin" });
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalledTimes(1));
    view.rerender(<InstallmentsPanel active={false} />);
    await act(async () => finish(withBackendActions(installments)));
    expect(screen.queryByText("HS0001-INS01")).not.toBeInTheDocument();
    view.rerender(<InstallmentsPanel active />);
    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
    expect(installmentListFixture).toHaveBeenCalledTimes(2);
  });

  it("合计请求未完成时先展示合约列表", async () => {
    let finish!: (value: ReturnType<typeof installmentTotals>) => void;
    const pending = new Promise<ReturnType<typeof installmentTotals>>((resolve) => { finish = resolve; });
    vi.mocked(installmentsApi.totals).mockReturnValueOnce(pending);
    renderLight(<InstallmentsPanel />, { user: "admin" });

    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
    expect(screen.getByText("合约数").closest(".ui-stat")).toHaveTextContent("-");
    await act(async () => { finish(installmentTotals({ total_count: 2 })); await pending; });
    expect(screen.getByText("合约数").closest(".ui-stat")).toHaveTextContent("2");
  });

  it("合计失败时保留列表并允许重试", async () => {
    vi.mocked(installmentsApi.totals).mockRejectedValueOnce(new Error("服务不可用"));
    renderLight(<InstallmentsPanel />, { user: "admin" });

    expect(await screen.findByText("HS0001-INS01")).toBeVisible();
    expect(await screen.findByText(/合计加载失败/)).toBeVisible();
    expect(screen.getByText("合约数").closest(".ui-stat")).toHaveTextContent("-");
    const calls = installmentListFixture.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByText("合约数").closest(".ui-stat")).toHaveTextContent("2"));
    expect(screen.queryByText(/合计加载失败/)).not.toBeInTheDocument();
    expect(installmentListFixture).toHaveBeenCalledTimes(calls);
  });

  it("合计字段缺失时显示错误而非零，并可重新加载", async () => {
    vi.mocked(installmentsApi.totals).mockResolvedValueOnce({ total_count: 2 } as never);
    renderLight(<InstallmentsPanel />, { user: "admin" });
    expect(await screen.findByText(/分期合计数据不完整/)).toBeVisible();
    expect(screen.getByText("HS0001-INS01")).toBeVisible();
    expect(screen.getByText("总应收", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("-");
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByText("总应收", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("500.00"));
  });

  it("分期导出同一帧多次触发只发送一次请求", async () => {
    let finish!: (blob: Blob) => void;
    vi.mocked(installmentsApi.exportFile).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    function Probe() {
      const controller = useContractTableController({ contractType: "STOCK_SALE", reloadKey: 0 });
      return <button onClick={() => { void controller.exportFile("csv"); void controller.exportFile("xlsx"); }}>连续导出</button>;
    }
    renderLight(<Probe />, { user: "admin" });
    await userEvent.click(screen.getByRole("button", { name: "连续导出" }));
    expect(installmentsApi.exportFile).toHaveBeenCalledTimes(1);
    await act(async () => { finish(new Blob(["csv"])); });
    vi.mocked(installmentsApi.exportFile).mockResolvedValueOnce(new Blob(["csv"]));
    await userEvent.click(screen.getByRole("button", { name: "连续导出" }));
    expect(installmentsApi.exportFile).toHaveBeenCalledTimes(2);
  });

  it("通知按合约号精确查询列表、合计和导出，手动搜索仍支持模糊查询", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(installmentsApi.exportFile).mockResolvedValue(new Blob(["csv"]));
    const panel = (exactContract: boolean) =>
      <BusinessSearch.Provider value={{ keyword: "HS0001-FQ", exactContract, setKeyword: vi.fn() }}>
        <InstallmentsPanel initialStatus="" />
      </BusinessSearch.Provider>;
    const view = renderLight(panel(true), { user: "admin" });
    await screen.findByText("HS0001-INS01");
    await user.click(screen.getByRole("button", { name: "导出分期与回款数据" }));
    await user.click(await screen.findByRole("menuitem", { name: "导出完整表格（CSV）" }));
    for (const query of [installmentsApi.page, installmentsApi.totals, installmentsApi.exportFile]) {
      await waitFor(() => expect(query).toHaveBeenLastCalledWith(expect.objectContaining({
        inst_no: "HS0001-FQ", keyword: undefined, contract_type: undefined,
      })));
    }
    view.rerender(panel(false));
    for (const query of [installmentsApi.page, installmentsApi.totals]) {
      await waitFor(() => expect(query).toHaveBeenLastCalledWith(expect.objectContaining({
        inst_no: undefined, keyword: "HS0001-FQ",
      })));
    }
  });

  it("从工作台进入全部合约时列表和合计不沿用原日期", async () => {
    const view = renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    await setAntdDateRange(document.body, userEvent.setup({ pointerEventsCheck: 0 }), "2026-10-01", "2026-10-31");
    await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ trade_date_from: "2026-10-01" })));
    view.rerender(<InstallmentsPanel active={false} />);
    vi.mocked(installmentsApi.page).mockClear();
    vi.mocked(installmentsApi.totals).mockClear();
    view.rerender(<InstallmentsPanel initialStatus="" />);
    for (const query of [installmentsApi.page, installmentsApi.totals]) {
      await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ status: undefined, trade_date_from: undefined, trade_date_to: undefined }));
    }
  });

  it("显示逾期入口筛选并可切回全部合约", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(installmentsApi.exportFile).mockResolvedValue(new Blob(["csv"]));
    const view = renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    await setAntdDateRange(document.body, user, "2026-10-01", "2026-10-31");
    await waitFor(() => expect(installmentsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ trade_date_from: "2026-10-01" })));
    view.rerender(<InstallmentsPanel active={false} />);
    vi.mocked(installmentsApi.page).mockClear();
    vi.mocked(installmentsApi.totals).mockClear();
    view.rerender(<InstallmentsPanel initialStatus="OVERDUE" />);
    await waitFor(() => expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OVERDUE" })));
    for (const query of [installmentsApi.page, installmentsApi.totals]) {
      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ status: "OVERDUE", trade_date_from: undefined, trade_date_to: undefined }));
    }
    expect(screen.getByText("合约状态：逾期")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("合约编号或订单编号"), "HS0001{enter}");
    await setAntdDateRange(document.body, user, "2026-10-01", "2026-10-31");
    await user.click(screen.getByRole("button", { name: "清除状态筛选" }));
    const remainingFilters = { keyword: "HS0001", trade_date_from: "2026-10-01", trade_date_to: "2026-10-31", status: undefined };
    await waitFor(() => expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining(remainingFilters)));
    expect(installmentsApi.totals).toHaveBeenLastCalledWith(expect.objectContaining(remainingFilters));
    expect(screen.queryByText("合约状态：逾期")).toBeNull();
    await user.click(screen.getByRole("button", { name: "导出分期与回款数据" }));
    await user.click(await screen.findByRole("menuitem", { name: "导出完整表格（CSV）" }));
    expect(installmentsApi.exportFile).toHaveBeenLastCalledWith(expect.objectContaining(remainingFilters));
  });

  it("导出使用当前合约类型、状态和日期筛选", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(installmentsApi.exportFile).mockResolvedValue(new Blob(["csv"]));
    renderLight(<InstallmentsPanel initialStatus="OVERDUE" />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    await user.type(screen.getByPlaceholderText("合约编号或订单编号"), "HS0001{enter}");
    await waitFor(() => expect(installmentsApi.totals).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS0001" })));
    await setAntdDateRange(document.body, user, "2026-10-01", "2026-10-31");
    await waitFor(() => expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS0001", status: "OVERDUE", contract_type: "STOCK_SALE", trade_date_from: "2026-10-01", trade_date_to: "2026-10-31" })));
    await user.click(screen.getByRole("button", { name: "导出分期与回款数据" }));
    await user.click(await screen.findByRole("menuitem", { name: "导出完整表格（CSV）" }));
    await waitFor(() => expect(installmentsApi.exportFile).toHaveBeenCalledWith({ format: "csv", keyword: "HS0001", status: "OVERDUE", contract_type: "STOCK_SALE", trade_date_from: "2026-10-01", trade_date_to: "2026-10-31", sort_desc: true }));
    await user.click(screen.getByRole("button", { name: "最旧在前" }));
    await user.click(screen.getByRole("button", { name: "导出分期与回款数据" }));
    await user.click(await screen.findByRole("menuitem", { name: "导出合约与逐期明细（工作簿）" }));
    await waitFor(() => expect(installmentsApi.exportFile).toHaveBeenCalledWith({ format: "xlsx", keyword: "HS0001", status: "OVERDUE", contract_type: "STOCK_SALE", trade_date_from: "2026-10-01", trade_date_to: "2026-10-31", sort_desc: false }));
  });

  it("坏账列使用列表配置键参与排序", async () => {
    vi.mocked(listColumnsApi.all).mockResolvedValueOnce([{
      code: "INSTALLMENT",
      label: "分期与回款",
      columns: [
        { key: "bad_debt", label: "坏账", locked: false, is_visible: true, sort_order: 0 },
        { key: "inst_no", label: "合约号", locked: false, is_visible: true, sort_order: 10 },
      ],
    }]);

    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    const headers = Array.from(document.querySelectorAll(".ant-table-thead tr:first-child th"))
      .map((header) => header.textContent?.trim())
      .filter(Boolean);
    expect(headers[0]).toBe("坏账");
  });

  it("库存分期首屏核对订单、合约应收、剩余和服务端汇总", async () => {
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    // 100 + 50*4 = 300.00
    expect(screen.getAllByText("300.00").length).toBeGreaterThanOrEqual(1);
    // 剩余 = 300 - 150 = 150.00
    expect(screen.getAllByText("150.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByPlaceholderText("开始日期")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("结束日期")).toBeInTheDocument();
    expect(installmentListFixture).toHaveBeenCalledWith(
      expect.objectContaining({ contract_type: "STOCK_SALE" }),
    );
    expect(vi.mocked(installmentsApi.totals)).toHaveBeenCalledWith(
      expect.objectContaining({ contract_type: "STOCK_SALE" }),
    );
    // 代分期（DFQ）下线后本面板专营库存分期出售（contractType=STOCK_SALE），
    // 不再有分期类型切换页签，故断言「无任何 tab」而非「选中分期出售 tab」。
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    for (const name of ["代分期", "提号分期", "代挂分期"]) {
      expect(screen.queryByText(name)).toBeNull();
    }
    expect(screen.getAllByText("HS-2026-0010").length).toBeGreaterThanOrEqual(1);
    await screen.findAllByText("总应收");
    // 「总应收」同时是统计卡 label 与表头 → 只在统计卡容器里找
    const receivable = screen
      .getAllByText("总应收")
      .map((el) => el.closest(".ui-stat"))
      .find(Boolean);
    expect(receivable?.textContent).toContain("500.00");
    const paid = screen
      .getAllByText("已收合计")
      .map((el) => el.closest(".ui-stat"))
      .find(Boolean);
    expect(paid?.textContent).toContain("350.00");
  });


  it("合计取服务端，不与当页明细相加（明细只回当前区间）", async () => {
    // 故意让服务端合计与两条明细之和（500 / 350）不同：卡片不得自己 reduce。
    vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals({
      total_receivable: "12345.67",
      total_paid: "8901.23",
      total_remaining: "3000.42",
      total_count: 2,
    }));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findAllByText("总应收");

    const receivable = screen
      .getAllByText("总应收")
      .map((el) => el.closest(".ui-stat"))
      .find(Boolean);
    expect(receivable?.textContent).toContain("12,345.67");

    const paid = screen
      .getAllByText("已收合计")
      .map((el) => el.closest(".ui-stat"))
      .find(Boolean);
    expect(paid?.textContent).toContain("8,901.23");
    expect(screen.getByText("剩余应收").closest(".ui-stat")).toHaveTextContent("3,000.42");
  });

  it("已交付合约禁用「登记收款」，未结清合约禁用「换绑交付」", async () => {
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    const active = screen.getByText("HS0001-INS01").closest("tr")!;
    expect(within(active).getByRole("progressbar", { name: "回款进度" })).toHaveAttribute("value", "50");
    expect(screen.getByRole("button", { name: "登记收款" })).toBeEnabled();
    const delivered = screen.getByText("HS0002-INS01").closest("tr")!;
    await userEvent.click(within(delivered).getByRole("button", { name: "更多" }));
    expect(screen.getAllByRole("button", { name: "登记收款" }).some(button => button.hasAttribute("disabled"))).toBe(true);
    expect(screen.getByRole("button", { name: "换绑交付" })).toBeDisabled();
  });

  it("已结清合约允许交付并限制后续操作", async () => {
    installmentListFixture.mockResolvedValueOnce(withBackendActions([{ ...installments[0], status: "SETTLED" }]));
    renderLight(<InstallmentsPanel />, { user: "admin" });
    await screen.findByText("HS0001-INS01");
    const deliverButtons = screen.getAllByRole("button", { name: /换绑交付/ });
    expect(deliverButtons.some((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.getByRole("button", { name: /登记收款/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /终止分期并退款/ })).toBeDisabled();
  });

});

// —— 原 InstallmentsPanel.actions.test.tsx ——
// 原 .actions 文件；fixture 与主文件同名，整体收进独立 describe 隔离作用域。
// 三个文件都是同一页 + 同一份 catalog automock，拆开只让 jsdom+antd 启动重复付费。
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
