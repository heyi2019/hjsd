import { appMessage } from "@/shared/ui/appFeedback";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { SessionContext, useSession } from "@/shared/state/session";
import { wechatApi } from "@/shared/api/wechat.api";
import { leadsApi } from "@/shared/api/leads.api";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { customerDetail, customerSummary, pageResponse } from "@fixtures/shared/api/api-responses";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
vi.mock("@/shared/api/wechat.api");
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

vi.mock("@/business/shared/order_detail/OrderDetailDialog", () => ({
  OrderDetailDialog: ({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) =>
    <button onClick={() => { onChanged(); onClose(); }}>订单保存后返回</button>,
}));

const customerRows = vi.fn<(params?: Parameters<typeof customersApi.page>[0]) => Promise<import("@/shared/api/types/customers").Customer[]>>();

const customers = [
  {
    id: 1,
    customer_no: "CUS-0001",
    display_name: "张三",
    phone: "13800008888",
    wechat: "zhangsan",
    qq: "10001",
    status: "ACTIVE",
    created_at: "2026-10-18T09:00:00",
    extra_values: { credit_level: "优质", legacy_note: "早期客户" },
  },
  {
    id: 2,
    customer_no: "CUS-0002",
    display_name: "李四",
    phone: "13900009999",
    wechat: "",
    qq: "",
    status: "DISABLED",
    created_at: "2026-09-30T09:00:00",
    extra_values: {},
  },
];

const counterparties = [
  {
    id: 11,
    counterparty_no: "CP-0001",
    display_name: "同行甲",
    type: "PEER",
    contact_name: "李经理",
    phone: "136****6666",
    wechat: "peer_a",
    qq: "20001",
    status: "ACTIVE",
    created_by: "admin", creator_display_name: "档案登记人",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(wechatApi.latestCustomerFollowup).mockResolvedValue(null);
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOptionSets();
  vi.mocked(customerRows).mockResolvedValue(customers);
  vi.mocked(customersApi.options).mockResolvedValue(customers);
  vi.mocked(customersApi.page).mockImplementation(async (params) => {
    const items = await vi.mocked(customerRows)(params);
    return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
  });
  vi.mocked(customersApi.summary).mockResolvedValue(customerSummary({ total_count: 27, month_count: 1, today_count: 1 }));
  vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
  vi.mocked(customersApi.detail).mockResolvedValue(customerDetail(customers[0], {
    overview: {
      order_count: 1,
      active_order_count: 1,
      completed_order_count: 0,
      cancelled_order_count: 0,
      last_trade_date: "2026-10-18",
      cumulative_profit: "250.00",
      installment_paid_total: "100.00",
      installment_receivable_total: "1000.00",
      installment_remaining_total: "900.00",
      overdue_period_count: 1,
    },
    business: [{
      order_id: 10,
      order_no: "HS-2026-0010",
      order_type: "HS",
      status: "ACTIVE",
      trade_date: "2026-10-18",
      roles: ["BUYER"],
    }],
    installments: [{
      id: 20,
      inst_no: "HS-2026-0010-INS01",
      order_id: 10,
      order_no: "HS-2026-0010",
      contract_type: "STOCK_SALE",
      status: "PENDING",
      display_status: "OVERDUE",
      principal: "1000.00",
      total_receivable: "1000.00",
      paid_amount: "100.00",
      remaining_amount: "900.00",
      overdue_periods: 1,
      first_due_on: "2026-10-17",
    }],
  }));
});
function periodStat(paneName: string | RegExp = "客户档案") {
  const row = within(screen.getByRole("tabpanel", { name: paneName })).getByText("总数", { selector: ".ui-stat__label" }).closest(".ui-stat-row") as HTMLElement;
  return within(row).getByText("本期新增").closest(".ui-stat");
}

function todayStat(paneName: string | RegExp = "客户档案") {
  const row = within(screen.getByRole("tabpanel", { name: paneName })).getByText("总数", { selector: ".ui-stat__label" }).closest(".ui-stat-row") as HTMLElement;
  return within(row).getByText("今日新增").closest(".ui-stat");
}

describe("CustomersPage：客户档案", () => {
  it("客户筛选无结果时可清空条件并恢复列表", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(customerRows).mockImplementation(async (params) => params?.keyword ? [] : customers);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001", {}, { timeout: 15_000 });
    await user.type(screen.getByRole("searchbox", { name: "搜索客户" }), "不存在{enter}");
    expect(await screen.findByText("没有符合条件的客户档案，请调整筛选条件")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "清空客户筛选条件" }));
    expect(await screen.findByText("CUS-0001")).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "搜索客户" })).toHaveValue("");
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.not.objectContaining({ created_from: expect.anything() }), { signal: expect.any(AbortSignal) }));
  });
  it("手机客户档案和合作方区分当期无结果与空库，清空后恢复全部日期", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...media, media: query, matches: query.includes(media.media) }));
    vi.mocked(customerRows).mockImplementation(async params => params?.created_from ? [] : customers);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByRole("button", { name: /张三/ })).toBeVisible();
    expect(vi.mocked(customersApi.page).mock.lastCall?.[0]).not.toHaveProperty("created_from");
    await user.click(screen.getByRole("tab", { name: "合作方" }));
    expect(await screen.findByText("暂无合作方")).toBeVisible();
    expect(vi.mocked(counterpartiesApi.page).mock.lastCall?.[0]).not.toHaveProperty("created_from");
    await user.click(screen.getByRole("tab", { name: "客户档案" }));
    await user.click(screen.getByRole("button", { name: /筛选/ }));
    await user.click(await screen.findByRole("button", { name: "本期" }));
    expect(await screen.findByText("没有符合条件的客户档案，请调整筛选条件")).toBeVisible();
    expect(screen.queryByText("暂无客户档案")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "合作方" }));
    expect(await screen.findByText("没有符合条件的合作方，请调整筛选条件")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "清空合作方筛选条件" }));
    expect(await screen.findByText("暂无合作方")).toBeVisible();
    expect(screen.queryByRole("button", { name: "清空合作方筛选条件" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "客户档案" }));
    expect(await screen.findByRole("button", { name: /张三/ })).toBeVisible();
  });
  it("手机点击客户整行进入详情并返回列表", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.mocked(window.matchMedia).mockImplementation((query) => ({ ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media) }));
    renderLight(<CustomersPage />, { user: "admin" });
    const row = await screen.findByRole("button", { name: /张三/ }, { timeout: 10000 });
    expect(screen.queryByRole("button", { name: "更多字段" })).toBeNull();
    await userEvent.click(row);
    expect(await screen.findByText("经营概览")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "返回客户列表" }));
    expect(await screen.findByRole("button", { name: /张三/ })).toBeVisible();
  });
  it("桌面合作方列表显示接口返回的数量统计", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue({
      ...pageResponse(counterparties), total: 23, total_count: 35, month_count: 7, today_count: 2,
    });
    renderLight(<CustomersPage />, { user: "admin" });
    await userEvent.click(await screen.findByRole("tab", { name: /合作方/ }));
    expect(await screen.findByText("同行甲")).toBeVisible();
    expect(within(screen.getByRole("tabpanel", { name: /合作方/ })).getByText("总数", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("35");
    await userEvent.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(periodStat(/合作方/)).toHaveTextContent("23"));
    expect(todayStat(/合作方/)).toHaveTextContent("2");
  });
  it("桌面客户列表在状态下显示服务端累计利润", async () => {
    vi.mocked(customerRows).mockResolvedValue([{ ...customers[0], cumulative_profit: "-275.00" }]);
    renderLight(<CustomersPage />, { user: "admin" });
    const row = (await screen.findByText("张三")).closest("tr");
    expect(row).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "累计利润" })).toBeVisible();
    expect(within(row as HTMLElement).getByText("-275.00")).toBeVisible();
  });
  it("首屏先显示客户表头，数据返回后在同一表格内显示", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let finishPage!: (value: Awaited<ReturnType<typeof customersApi.page>>) => void;
    const configPending = new Promise<Awaited<ReturnType<typeof optionSetsApi.get>>>((resolve) => { finishConfig = resolve; });
    const pagePending = new Promise<Awaited<ReturnType<typeof customersApi.page>>>((resolve) => { finishPage = resolve; });
    vi.mocked(optionSetsApi.get).mockReturnValueOnce(configPending);
    vi.mocked(customersApi.page).mockReturnValueOnce(pagePending);

    const { container } = renderLight(<CustomersPage />, { user: "admin" });
    expect(screen.getByRole("columnheader", { name: "客户" })).toBeVisible();
    const table = container.querySelector(".customer-table");
    expect(table).not.toBeNull();
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeVisible();
    expect(screen.queryByText("客户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.queryByText("暂无客户档案")).not.toBeInTheDocument();

    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); });
    await waitFor(() => expect(customersApi.page).toHaveBeenCalled());
    expect(container.querySelector(".customer-table")).toBe(table);
    expect(screen.getByRole("columnheader", { name: "客户" })).toBeVisible();
    expect(screen.queryByText("CUS-0001")).not.toBeInTheDocument();

    await act(async () => { finishPage(pageResponse(customers)); await pagePending; });
    expect(await screen.findByText("CUS-0001")).toBeVisible();
    expect(container.querySelector(".customer-table")).toBe(table);
    expect(screen.queryByRole("status", { name: "正在加载数据" })).toBeNull();
  });

  it("从工作台查看本人客户后可按创建日期细筛，再次进入时恢复全部创建日期", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const entry = { from: "2026-11-16", to: "2026-12-15" };
    const view = renderLight(<CustomersPage customerOrderFilter={entry} />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({
      mine_orders: true, created_from: expect.any(String), trade_date_from: entry.from,
    }), { signal: expect.any(AbortSignal) }));
    const reads = [vi.mocked(customersApi.page).mock.lastCall?.[1]?.signal,
      vi.mocked(customersApi.summary).mock.lastCall?.[1]?.signal];
    expect(reads.map(signal => signal?.aborted)).toEqual([false, false]);
    view.rerender(<CustomersPage active={false} />);
    expect(reads.map(signal => signal?.aborted)).toEqual([true, true]);
    vi.mocked(customersApi.page).mockClear();
    vi.mocked(customersApi.summary).mockClear();
    view.rerender(<CustomersPage customerOrderFilter={entry} />);
    for (const api of [customersApi.page, customersApi.summary]) {
      await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
      const params = vi.mocked(api).mock.calls[0][0];
      expect(params).toMatchObject({ mine_orders: true, trade_date_from: entry.from, trade_date_to: entry.to });
      expect(params).not.toHaveProperty("created_from");
      expect(params).not.toHaveProperty("created_to");
    }
  });

  it("客户需求池默认全部，不继承客户档案的创建日期，列表与统计同步切换", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("button", { name: "上期" }));
    await user.click(screen.getByRole("tab", { name: "客户需求池" }));
    await waitFor(() => expect(leadsApi.summary).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    for (const api of [leadsApi.page, leadsApi.summary]) {
      const params = vi.mocked(api).mock.calls[0][0];
      for (const key of ["created_from", "created_to", "todo", "status"]) expect(params).not.toHaveProperty(key);
    }
    await user.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => {
      for (const api of [leadsApi.page, leadsApi.summary]) {
        expect(api).toHaveBeenLastCalledWith(expect.objectContaining({ created_from: expect.any(String), created_to: expect.any(String) }), { signal: expect.any(AbortSignal) });
      }
    });
  });

  it("切换创建日期只刷新当前客户页签", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenCalledTimes(1));
    vi.mocked(customersApi.page).mockClear();
    vi.mocked(customersApi.summary).mockClear();
    vi.mocked(counterpartiesApi.page).mockClear();
    await user.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenCalledTimes(1));
    const period = vi.mocked(counterpartiesApi.page).mock.calls[0][0];
    expect(customersApi.page).not.toHaveBeenCalled();
    expect(customersApi.summary).not.toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "客户档案" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenCalledTimes(1));
    expect(customersApi.page).toHaveBeenCalledWith(expect.objectContaining({ created_from: period?.created_from, created_to: period?.created_to }), { signal: expect.any(AbortSignal) });
    expect(customersApi.summary).toHaveBeenCalledTimes(1);
  });

  it("统计尚未返回时先展示已返回的客户列表", async () => {
    let finish!: (value: ReturnType<typeof customerSummary>) => void;
    const pending = new Promise<ReturnType<typeof customerSummary>>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.summary).mockReturnValueOnce(pending);
    vi.mocked(customersApi.page).mockResolvedValueOnce(pageResponse(customers, { total: 11, limit: 10 }));
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByText("CUS-0001")).toBeVisible();
    expect(todayStat()).toHaveTextContent("-");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByTitle("2"));
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 10 }), { signal: expect.any(AbortSignal) }));
    expect(customersApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { finish(customerSummary({ month_count: 3, today_count: 1 })); await pending; });
    expect(todayStat()).toHaveTextContent("1");
  });

  it("统计请求失败时保留客户列表并提示重试", async () => {
    vi.mocked(customersApi.summary).mockRejectedValueOnce(new Error("客户统计读取失败"));
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByText("CUS-0001")).toBeVisible();
    expect(await screen.findByText(/客户统计读取失败/)).toBeVisible();
    expect(todayStat()).toHaveTextContent("不可用");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(todayStat()).toHaveTextContent("1"));
  });

  it("客户新增统计重试只刷新统计并保留当前档案", async () => {
    vi.mocked(customersApi.summary).mockResolvedValueOnce(customerSummary({ month_count: 0, today_count: 2 }));
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByText("CUS-0001")).toBeVisible();
    expect(await screen.findByText(/客户统计数据不完整/)).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(todayStat()).toHaveTextContent("1"));
    expect(customersApi.page).toHaveBeenCalledTimes(1);
  });

  it("客户筛选失败隐藏旧数据，重试后显示当前结果", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    vi.mocked(customersApi.page).mockRejectedValueOnce(new Error("客户筛选失败"));
    await user.click(screen.getByRole("button", { name: "上期" }));
    expect(await screen.findByText(/客户筛选失败/)).toBeVisible();
    expect(screen.queryByText("CUS-0001")).toBeNull();
    expect(screen.queryByText("客户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(within(screen.getByRole("tabpanel", { name: "客户档案" })).getByText("总数", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
    expect(periodStat()).toHaveTextContent("不可用");
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CUS-0001")).toBeInTheDocument();
  });

  it("客户详情失败时保留列表，并可在详情内重试", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(customersApi.detail).mockRejectedValueOnce(new Error("客户详情读取失败"));
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(await screen.findByText("CUS-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/客户详情读取失败/)).toBeVisible();
    expect(screen.getByText("CUS-0002")).toBeInTheDocument();
    expect(screen.queryByText("客户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("13800008888")).toBeVisible();
    expect(await within(drawer).findByText("暂无待跟进需求")).toBeVisible();
    expect(await within(drawer).findByText("暂无人工跟进记录")).toBeVisible();
  });

  it("客户详情数据缺失时在抽屉提示并可重试", async () => {
    vi.mocked(customersApi.detail).mockResolvedValueOnce({ customer: customers[0] } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(await screen.findByText("CUS-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("客户详情数据不完整，请重新加载")).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("13800008888")).toBeVisible();
  });

  it("深链打开客户详情失败后仍可在抽屉中重试", async () => {
    vi.mocked(customersApi.detail).mockRejectedValueOnce(new Error("客户详情读取失败"));
    renderLight(<CustomersPage focusCustomerId={1} />, { user: "admin" });
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/客户详情读取失败/)).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("13800008888")).toBeVisible();
    expect(customersApi.detail).toHaveBeenLastCalledWith(1, expect.any(AbortSignal));
  });

  it("客户翻页保留统计，切换周期只请求第一页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(customersApi.page).mockImplementation(async (params) => pageResponse(
      params?.offset === 10 ? [{ ...customers[1], customer_no: "CUS-PAGE2" }] : [customers[0]],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(periodStat()).toHaveTextContent("11"));
    let finish!: (value: ReturnType<typeof pageResponse>) => void;
    const pending = new Promise<ReturnType<typeof pageResponse>>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.page).mockClear().mockReturnValueOnce(pending as never);
    await user.click(screen.getByTitle("2"));
    expect(customersApi.page).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("CUS-PAGE2")).not.toBeInTheDocument();
    expect(periodStat()).toHaveTextContent("11");
    expect(customersApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { finish(pageResponse([{ ...customers[1], customer_no: "CUS-PAGE2" }], { total: 11, limit: 10, offset: 10 })); await pending; });
    expect(await screen.findByText("CUS-PAGE2")).toBeInTheDocument();
    expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), { signal: expect.any(AbortSignal) });
    vi.mocked(customersApi.page).mockClear();
    vi.mocked(customersApi.summary).mockClear();
    await user.click(screen.getByRole("button", { name: "上期" }));
    await screen.findByText("CUS-0001");
    expect(customersApi.page).toHaveBeenCalledTimes(1);
    expect(customersApi.page).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }), { signal: expect.any(AbortSignal) });
    expect(customersApi.summary).not.toHaveBeenCalled();
  });


  it("切换创建日期时不显示旧周期的客户统计", async () => {
    let finish!: (value: ReturnType<typeof pageResponse>) => void;
    const pending = new Promise<ReturnType<typeof pageResponse>>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.page).mockResolvedValueOnce(pageResponse(customers)).mockReturnValueOnce(pending as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    const stat = within(screen.getByRole("tabpanel", { name: "客户档案" })).getByText("总数", { selector: ".ui-stat__label" }).closest(".ui-stat") as HTMLElement;
    expect(stat).toHaveTextContent("27");
    expect(periodStat()).toHaveTextContent("-");
    await user.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(customersApi.page).toHaveBeenCalledTimes(2));
    expect(periodStat()).toHaveTextContent("-");
    await act(async () => { finish(pageResponse([])); await pending; });
    expect(periodStat()).toHaveTextContent("0");
    expect(stat).toHaveTextContent("27");
    expect(todayStat()).toHaveTextContent("1");
    expect(customersApi.summary).toHaveBeenCalledTimes(1);
    expect(vi.mocked(customersApi.summary).mock.calls[0][0]).not.toHaveProperty("created_from");
  });
  it("深链客户详情不等待客户列表返回", async () => {
    let finish!: (value: Awaited<ReturnType<typeof customersApi.page>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof customersApi.page>>>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.page).mockReturnValueOnce(pending);
    renderLight(<CustomersPage focusCustomerId={1} />);
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeInTheDocument();
    expect(customersApi.detail).toHaveBeenCalledWith(1, expect.any(AbortSignal));
    await act(async () => finish(pageResponse([]) as never));
  });

  it("离开客户中心后普通进入不会重新弹出上次详情", async () => {
    const view = renderLight(<CustomersPage focusCustomerId={1} />);
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeVisible();
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalled());
    await waitFor(() => expect(wechatApi.latestCustomerFollowup).toHaveBeenCalled());
    const reads = [
      vi.mocked(customersApi.detail).mock.lastCall?.[1],
      vi.mocked(leadsApi.page).mock.lastCall?.[1]?.signal,
      vi.mocked(wechatApi.latestCustomerFollowup).mock.lastCall?.[1],
    ];
    expect(reads.map(signal => signal?.aborted)).toEqual([false, false, false]);
    view.rerender(<CustomersPage active={false} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(reads.map(signal => signal?.aborted)).toEqual([true, true, true]);
    await act(async () => { view.rerender(<CustomersPage />); });
    expect(await screen.findByRole("link", { name: "CUS-0001" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<CustomersPage focusCustomerId={1} />);
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    view.rerender(<CustomersPage active={false} />);
    view.rerender(<CustomersPage focusCustomerId={1} />);
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeVisible();
  });

  it("从客户列表打开详情后离开，再普通进入保持列表", async () => {
    const view = renderLight(<CustomersPage />);
    await userEvent.click(await screen.findByRole("link", { name: "CUS-0001" }));
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeVisible();
    view.rerender(<CustomersPage active={false} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { view.rerender(<CustomersPage />); });
    expect(await screen.findByRole("link", { name: "CUS-0001" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("切换深链客户时忽略较晚返回的旧详情", async () => {
    let finish!: (value: Awaited<ReturnType<typeof customersApi.detail>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof customersApi.detail>>>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.detail).mockReturnValueOnce(pending).mockResolvedValueOnce(customerDetail(customers[1]));
    const view = renderLight(<CustomersPage focusCustomerId={1} />);
    await waitFor(() => expect(customersApi.detail).toHaveBeenCalledWith(1, expect.any(AbortSignal)));
    view.rerender(<CustomersPage focusCustomerId={2} />);
    expect(await screen.findByText("客户档案 · CUS-0002")).toBeVisible();
    await act(async () => finish(customerDetail(customers[0])));
    expect(screen.getByText("客户档案 · CUS-0002")).toBeVisible();
    expect(screen.queryByText("客户档案 · CUS-0001")).toBeNull();
  });

  it("从客户中心深链参数打开指定合作方卡片", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(counterparties[0]);
    renderLight(<CustomersPage focusCounterpartyId={11} />);
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeInTheDocument();
    expect(counterpartiesApi.get).toHaveBeenCalledWith(11, false, expect.any(AbortSignal));
  });

  it("客户档案与合作方分栏并展示客户编号及状态", async () => {
    renderLight(<CustomersPage />);
    expect(await screen.findByText("CUS-0001")).toBeInTheDocument();
    expect(screen.getByText("CUS-0002")).toBeInTheDocument();
    expect(screen.getByText("正常")).toBeInTheDocument(); // ACTIVE
    expect(screen.getAllByText("已拉黑").length).toBeGreaterThanOrEqual(1); // DISABLED
    expect(screen.getByRole("tab", { name: "客户档案" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /合作方/ })).toBeInTheDocument();
    expect(document.querySelector(".customer-list-filters button button")).toBeNull();
  });

  it("客户编号和合作方编号点击后打开详情", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({
      ...counterparties[0],
      overview: { order_count: 2, active_order_count: 1, completed_order_count: 1, cumulative_profit: "350.00" },
      orders: [{ order_id: 10, order_no: "TH-2026-0010", order_type: "TH", status: "COMPLETED", trade_date: "2026-10-18", roles: ["PEER"], profit_recognized: true, profit: "350.00" }],
    });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");

    await user.click(screen.getByRole("link", { name: "CUS-0001" }));
    expect(await screen.findByText("客户档案 · CUS-0001")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("link", { name: "CP-0001" }));
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeInTheDocument();
    expect(screen.getByText("订单数")).toBeInTheDocument();
    expect(screen.getByTestId("counterparty-detail-profit")).toHaveTextContent("累计利润");
    const orderCountCard = screen.getByTestId("counterparty-detail-order-count");
    const profitCard = screen.getByTestId("counterparty-detail-profit");
    const ordersHeading = screen.getByRole("heading", { name: "成单明细" });
    expect(orderCountCard.compareDocumentPosition(ordersHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(profitCard.compareDocumentPosition(ordersHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(orderCountCard.closest(".ui-stat")).toBeInTheDocument();
    expect(profitCard.closest(".ui-stat")).toBeInTheDocument();
    expect(screen.getByText("成单明细")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "TH-2026-0010" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "成单明细", level: 3 })).toBeVisible();
    const orderRow = screen.getByText("TH-2026-0010").closest("tr")!;
    expect(within(orderRow).getByText("350.00").closest("td")).toHaveStyle({ textAlign: "right" });
  });


  it("客户状态筛选覆盖已合并状态", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("combobox", { name: "客户状态" }));
    expect(await screen.findByText("已合并", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("客户档案和合作方支持按已停用的创建操作人筛选", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
      { id: 2, username: "alice", display_name: "小雅", is_active: false },
    ]);
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");

    await user.click(screen.getByRole("combobox", { name: "客户创建操作人筛选" }));
    await user.click((await screen.findAllByText("小雅", { selector: ".ant-select-item-option-content" }))[0]);
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith({
      created_by: ["alice"],
      limit: 10,
      offset: 0,
    }, { signal: expect.any(AbortSignal) }));
    expect(customersApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ created_by: ["alice"] }), { signal: expect.any(AbortSignal) });

    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("combobox", { name: "合作方创建操作人筛选" }));
    const creatorOptions = await screen.findAllByText("小雅", { selector: ".ant-select-item-option-content" });
    await user.click(creatorOptions[creatorOptions.length - 1]);
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith({
      created_by: ["alice"],
      limit: 10,
      offset: 0,
    }, { signal: expect.any(AbortSignal) }));
  });

  it("FE-242：客户接口失败时统计显示不可用并保护依赖入口", async () => {
    vi.mocked(customerRows).mockRejectedValueOnce({ isAxiosError: true, message: "customers down" });
    renderLight(<CustomersPage />, { user: "admin" });

    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("客户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    const stats = document.querySelector(".ui-stat-row") as HTMLElement;
    expect(within(stats).getAllByText("不可用")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "导出客户数据" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /新建客户/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "客户状态" })).toBeDisabled();
  });

  it("业务错误码给出可执行的处置提示", async () => {
    vi.mocked(customerRows).mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { code: "PERMISSION_DENIED", message: "当前角色无此权限" } },
      message: "Request failed",
    });
    renderLight(<CustomersPage />);
    expect(await screen.findByText(/联系管理员/)).toBeInTheDocument();
  });

  it.each(["新建", "编辑"])("客户%s时配置加载失败禁止提交并可重试", async (action) => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    let fail = true;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => {
      if (scope === "CUSTOMER" && fail) throw new Error("客户字段配置不可用");
      return scope === "CUSTOMER" ? [{ id: 1, order_type_code: "CUSTOMER", field_key: "credit_level", label: "信用等级", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true }] as never : [];
    });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    if (action === "新建") await ui.click(screen.getByRole("button", { name: "新建客户" }));
    else {
      await ui.click((await screen.findAllByRole("button", { name: /详情/ }))[0]);
      await ui.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /编辑/ }));
    }
    const modal = await screen.findByRole("dialog", { name: action === "新建" ? "新建客户" : "编辑客户 · CUS-0001" });
    expect(await within(modal).findByText(/客户字段配置不可用/)).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: action === "新建" ? "建档" : "保存" })).toBeDisabled();
    fail = false;
    await ui.click(within(modal).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(within(modal).getByRole("button", { name: action === "新建" ? "建档" : "保存" })).toBeEnabled());
    if (action === "编辑") expect(within(modal).getByLabelText("信用等级")).toHaveValue("优质");
  });

  it("新建客户与合作方分别加载各自的表单字段配置", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => (
      scope === "CUSTOMER"
        ? [{ id: 101, order_type_code: "CUSTOMER", field_key: "display_name", label: "客户称呼", field_type: "TEXT", options: null, required: true, is_active: true, sort_order: 10, locked: false, is_custom: false, note: null }]
        : [{ id: 102, order_type_code: "COUNTERPARTY", field_key: "type", label: "合作类型", field_type: "SELECT", options: null, required: true, is_active: true, sort_order: 10, locked: false, is_custom: false, note: null }]
    ) as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");

    await user.click(screen.getByRole("button", { name: /新建客户$/ }));
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("CUSTOMER", true));
    expect(screen.getByLabelText("客户称呼")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click((await screen.findByRole("button", { name: /新建合作方$/ })));
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("COUNTERPARTY", true));
    expect(screen.getByLabelText("合作类型")).toBeInTheDocument();
  });

  it("客户和合作方页面已打开时，自定义字段变更后无需刷新即可使用", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let updated = false;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => updated ? [{
      id: scope === "CUSTOMER" ? 201 : 202,
      order_type_code: scope,
      field_key: "new_custom_field",
      label: scope === "CUSTOMER" ? "客户新字段" : "合作方新字段",
      field_type: "TEXT",
      options: null,
      required: false,
      is_active: true,
      sort_order: 1,
      locked: false,
      is_custom: true,
    }] as never : []);
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("COUNTERPARTY", true));

    updated = true;
    await act(async () => { notifyReferenceDataChanged("formFields"); });
    await user.click(screen.getByRole("button", { name: /新建合作方$/ }));
    await user.type(await screen.findByLabelText("名称"), "新合作方");
    await user.type(await screen.findByLabelText("合作方新字段"), "更新后的字段值");
    expect(screen.getByLabelText("合作方新字段").closest(".business-form-layout-2x5")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      extra_values: { new_custom_field: "更新后的字段值" },
    }), expect.any(String)));
    await user.click(screen.getByRole("tab", { name: "客户档案" }));
    await user.click(screen.getByRole("button", { name: /新建客户$/ }));
    expect(await screen.findByLabelText("客户新字段")).toBeInTheDocument();
  });

  it("统计区按创建期次展示本期新增和今日新增", async () => {
    vi.setSystemTime(new Date("2026-10-18T12:00:00"));
    renderLight(<CustomersPage />);
    await screen.findByText("CUS-0001");

    expect(within(screen.getByRole("tabpanel", { name: "客户档案" })).getByText("总数", { selector: ".ui-stat__label" })).toBeInTheDocument();

    const stats = document.querySelector(".ui-stat-row");
    expect(stats?.children).toHaveLength(3);
    expect(within(stats as HTMLElement).getByText("总数")).toBeInTheDocument();
    expect(within(stats as HTMLElement).getByText("本期新增")).toBeInTheDocument();
    expect(within(stats as HTMLElement).getByText("今日新增")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "本期" }));
    await waitFor(() => expect(periodStat()).toHaveTextContent("2"));
    expect(todayStat()).toHaveTextContent("1");
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(periodStat()).toHaveTextContent("-"));
  });

  it("合作方复用客户的详情、编辑和拉黑操作", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(counterparties[0]);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");

    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    expect(within(panel).getByText("CP-0001")).toBeInTheDocument();
    expect(within(panel).getByText("档案登记人")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /详情/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /编辑/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /拉黑/ })).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: /详情/ }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("合作方档案 · CP-0001")).toBeInTheDocument();
    expect(within(drawer).getByText("创建操作人")).toBeInTheDocument();
    expect(within(drawer).getByText("档案登记人")).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: /编辑/ })).toBeInTheDocument();
  });

  it("已合并（终态）客户行只保留详情，不暴露合并/拉黑/解除拉黑（L1595）", async () => {
    vi.mocked(customerRows).mockResolvedValue([
      {
        id: 3,
        customer_no: "CUS-0010",
        display_name: "王五",
        phone: "137****7777",
        wechat: "",
        qq: "",
        status: "MERGED",
        created_at: "2026-08-01T09:00:00",
        extra_values: {},
      },
    ]);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0010");

    const row = screen.getByText("CUS-0010").closest("tr") as HTMLElement;
    expect(within(row).getByText("详情")).toBeInTheDocument();
    // 终态只保留详情，合并/拉黑/解除拉黑均不应出现
    expect(within(row).queryByText("合并")).not.toBeInTheDocument();
    expect(within(row).queryByText("拉黑")).not.toBeInTheDocument();
    expect(within(row).queryByText("解除拉黑")).not.toBeInTheDocument();
  });
});

describe("CustomersPage：权限门控与写操作", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  const fieldDefs = [
    { id: 1, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "game_category", label: "常玩品类", field_type: "MULTI_SELECT", options: [{ value: "王者荣耀", label: "王者荣耀" }, { value: "和平精英", label: "和平精英" }], required: false, sort_order: 10, is_active: true },
    { id: 2, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "credit_level", label: "信用评级", field_type: "SELECT", options: [{ value: "优质", label: "优质" }, { value: "一般", label: "一般" }, { value: "观察", label: "观察" }, { value: "黑名单", label: "黑名单" }], required: false, sort_order: 20, is_active: true },
    { id: 3, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "referrer", label: "转介绍人", field_type: "TEXT", options: null, required: false, sort_order: 30, is_active: true },
    { id: 4, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "legacy_note", label: "历史备注", field_type: "TEXT", options: null, required: false, sort_order: 40, is_active: false },
  ] as unknown as import("@/shared/api/types/forms").OrderFormField[];

  const customers = [
    { id: 1, customer_no: "CUS-0001", display_name: "张三", phone: "138****8888", wechat: "zhangsan", qq: "10001", status: "ACTIVE", created_by: "admin", creator_display_name: "档案登记人", extra_values: { credit_level: "优质", legacy_note: "早期客户" } },
    { id: 2, customer_no: "CUS-0002", display_name: "李四", phone: "139****9999", wechat: "", qq: "", status: "DISABLED", extra_values: {} },
  ];

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.clearAllMocks();
    seedOptionSets();
    vi.mocked(customerRows).mockResolvedValue(customers);
  vi.mocked(customersApi.options).mockResolvedValue(customers);
    vi.mocked(customersApi.page).mockImplementation(async (params) => {
      const items = await vi.mocked(customerRows)(params);
      return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
    });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(fieldDefs);
    vi.mocked(customersApi.detail).mockResolvedValue(customerDetail(customers[0], {
      overview: { order_count: 1, active_order_count: 1, completed_order_count: 0, cancelled_order_count: 0, last_trade_date: "2026-10-18", cumulative_profit: "250.00", installment_paid_total: "100.00", installment_receivable_total: "1000.00", installment_remaining_total: "900.00", overdue_period_count: 1 },
      business: [{ order_id: 10, order_no: "HS-2026-0010", order_type: "HS", status: "ACTIVE", trade_date: "2026-10-18", roles: ["BUYER"] }],
      installments: [{ id: 20, inst_no: "HS-2026-0010-INS01", order_id: 10, order_no: "HS-2026-0010", contract_type: "STOCK_SALE", status: "PENDING", display_status: "OVERDUE", principal: "1000.00", total_receivable: "1000.00", paid_amount: "100.00", remaining_amount: "900.00", overdue_periods: 1, first_due_on: "2026-10-17" }],
    }));
  });

  it.each([
    ["admin", true, true, true], ["operator", true, false, true],
    ["employee", false, false, false], ["finance", false, false, false], ["auditor", false, false, false],
  ] as const)("%s 的客户档案手机和电脑操作权限一致", async (role, create, merge, update) => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia");
    for (const mobile of [false, true]) {
      matchMedia.mockImplementation((query) => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
      const view = renderLight(<CustomersPage />, { user: role });
      const item = await screen.findByText("CUS-0001");
      expect(Boolean(screen.queryByRole("button", { name: mobile ? "新建" : "新建客户" }))).toBe(create);
      if (mobile) await ui.click(item.closest("button")!);
      const row = mobile ? (await screen.findByText("客户详情")).closest("section")! : item.closest("tr")!;
      if (mobile) {
        await within(row).findByText("经营概览");
        expect(within(row).queryByRole("button", { name: /^(编辑|合并|拉黑)$/ })).toBeNull();
        const trigger = within(row).queryByRole("button", { name: "操作" });
        expect(Boolean(trigger)).toBe(merge || update);
        if (trigger) {
          await ui.click(trigger);
          const menu = within(await screen.findByRole("menu"));
          expect(Boolean(menu.queryByRole("menuitem", { name: "编辑" }))).toBe(update);
          expect(Boolean(menu.queryByRole("menuitem", { name: "合并" }))).toBe(merge);
          expect(Boolean(menu.queryByRole("menuitem", { name: "拉黑" }))).toBe(update);
        }
      } else {
        expect(within(row).getByRole("button", { name: "详情" })).toBeInTheDocument();
        if (merge || update) await ui.click(within(row).getByRole("button", { name: "更多客户操作" }));
        expect(Boolean(screen.queryByRole("button", { name: "合并" }))).toBe(merge);
        expect(Boolean(screen.queryByRole("button", { name: "拉黑" }))).toBe(update);
      }
      view.unmount();
    }
    matchMedia.mockRestore();
  });

  it("admin 可见「新建客户」入口，且非 ACTIVE 客户合并按钮禁用", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    expect(screen.getByRole("button", { name: /新建/ })).toBeInTheDocument();
    const more = screen.getAllByRole("button", { name: "更多客户操作" });
    expect(more).toHaveLength(2);
    await ui.click(more[0]);
    expect(await screen.findByRole("button", { name: "合并" })).toBeEnabled();
    await ui.click(more[1]);
    expect(await screen.findByRole("button", { name: "合并" })).toBeDisabled();
  });

  it("viewer 无 customer.create 权限 → 新建入口不渲染", async () => {
    renderLight(<CustomersPage />, { user: "viewer" });
    await screen.findByText("暂无可查看的客户资料");
    expect(screen.queryByText("CUS-0001")).toBeNull();
    expect(screen.queryByRole("button", { name: /新建/ })).toBeNull();
  });

  it("新建客户提交后回传字段并刷新列表", async () => {
    resolveMockOnce(vi.mocked(customersApi.create), { customer: { id: 3, customer_no: "CUS-0003" }, duplicate_candidates: [] });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getByRole("button", { name: /新建/ }));
    await ui.type(await screen.findByLabelText("名字"), "王五");
    await ui.click(screen.getByRole("button", { name: /建\s*档/ }));
    await waitFor(() => expect(vi.mocked(customersApi.create)).toHaveBeenCalled());
    expect(vi.mocked(customersApi.create).mock.calls[0][0]).toMatchObject({ display_name: "王五" });
    await waitFor(() => expect(customersApi.summary).toHaveBeenCalledTimes(2));
  });

  it("重复候选不拦截，只提示（创建仍成功）", async () => {
    const warningSpy = vi.spyOn(appMessage, "warning");
    resolveMockOnce(vi.mocked(customersApi.create), { customer: { id: 4 }, duplicate_candidates: [{ id: 2 }] });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getByRole("button", { name: /新建/ }));
    await ui.type(await screen.findByLabelText("名字"), "李四");
    await ui.click(screen.getByRole("button", { name: /建\s*档/ }));
    await waitFor(() => expect(vi.mocked(customersApi.create)).toHaveBeenCalled());
    expect(warningSpy).toHaveBeenCalledWith(expect.stringContaining("重复候选"));
    await waitFor(() => expect(vi.mocked(customersApi.page)).toHaveBeenCalledTimes(2));
  });

  it("合并弹窗取消后重开不残留上次选的目标客户与原因", async () => {
    vi.mocked(customerRows).mockResolvedValue([
      { id: 1, customer_no: "CUS-0001", display_name: "张三", phone: "138****8888", status: "ACTIVE", extra_values: {} },
      { id: 2, customer_no: "CUS-0002", display_name: "李四", phone: "139****9999", status: "ACTIVE", extra_values: {} },
    ]);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
    await ui.click(await screen.findByRole("button", { name: "合并" }));
    const dialog = await screen.findByRole("dialog");
    await ui.click(within(dialog).getByLabelText("目标客户（需为有效客户）", { selector: "input" }).closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("CUS-0002 李四", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(dialog).getByLabelText("合并原因"), "重复建档，保留李四");
    await ui.click(dialog.querySelector(".ant-modal-close") as Element);
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
    await ui.click(await screen.findByRole("button", { name: "合并" }));
    await waitFor(() => {
      const dialogs = document.querySelectorAll<HTMLElement>(".ant-modal-content");
      const reopened = Array.from(dialogs).find((el) => el.textContent?.includes("合并客户 · CUS-0001"));
      expect(reopened).toBeTruthy();
      expect(within(reopened!).getByLabelText("合并原因")).toHaveValue("");
      expect(reopened!.querySelector("#target_customer_id")?.closest(".ant-form-item")?.querySelector(".ant-select-selection-item")).toBeNull();
    });
  });

  it("仅有客户查看权时保留关联订单并隐藏分期明细和金额", async () => {
    function RestrictedProfile() {
      const session = useSession();
      const permissions = new Set(["customer.read"]);
      return <SessionContext.Provider value={{ ...session, permissions, can: code => permissions.has(code) }}>
        <CustomersPage />
      </SessionContext.Provider>;
    }
    renderLight(<RestrictedProfile />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详情/ })[0]);
    const drawer = within(await screen.findByRole("dialog"));
    expect((await drawer.findAllByText("HS-2026-0010")).length).toBeGreaterThan(0);
    expect(drawer.queryByText("分期收款")).toBeNull();
    expect(drawer.queryByText("HS-2026-0010-INS01")).toBeNull();
    expect(drawer.queryByText(/分期已收|分期应收|剩余应收|逾期期数/)).toBeNull();
  });

  it("客户档案标明微信跟进来自合并前客户", async () => {
    vi.mocked(wechatApi.latestCustomerFollowup).mockResolvedValueOnce({
      id: 1, conversation_id: 100, customer_id: 2, source_customer_no: "CUS-0022", status_code: null, status_label: null,
      note: "旧客户会话记录", created_at: "2026-10-18T09:00:00", created_by: "admin",
    });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详情/ })[0]);
    const drawer = within(await screen.findByRole("dialog"));
    expect(await drawer.findByText("旧客户会话记录")).toBeVisible();
    expect(drawer.getByText("合并前客户")).toBeVisible();
    expect(drawer.getByText("CUS-0022")).toBeVisible();
    expect(drawer.getByRole("button", { name: "查看原会话" })).toBeVisible();
  });

  it("从档案保存订单后同步刷新客户详情和列表", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详情/ })[0]);
    const drawer = within(await screen.findByRole("dialog"));
    await ui.click((await drawer.findAllByRole("button", { name: "HS-2026-0010" }))[0]);
    vi.mocked(customersApi.page).mockClear();
    vi.mocked(customersApi.detail).mockClear();
    await ui.click(await screen.findByRole("button", { name: "订单保存后返回" }));
    await waitFor(() => expect(customersApi.detail).toHaveBeenCalledWith(1, expect.any(AbortSignal)));
    expect(customersApi.page).toHaveBeenCalledTimes(1);
  });

  it("客户详情加载经营概览、关联订单和分期收款", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    expect(vi.mocked(customersApi.detail)).toHaveBeenCalledWith(1, expect.any(AbortSignal));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("经营概览")).toBeInTheDocument();
    expect(within(drawer).getByText("累计利润")).toBeInTheDocument();
    expect(within(drawer).getByText("250.00")).toBeInTheDocument();
    expect(within(drawer).getByText("档案登记人")).toBeInTheDocument();
    expect(within(drawer).getAllByText("关联订单").length).toBeGreaterThanOrEqual(2);
    expect(within(drawer).getAllByRole("button", { name: "HS-2026-0010" })).toHaveLength(2);
    expect(within(drawer).getByText("分期收款")).toBeInTheDocument();
    expect(within(drawer).getByRole("cell", { name: "逾期" })).toBeVisible();
    expect(within(drawer).getByText("逾期 1 期")).toBeInTheDocument();
    expect(within(drawer).queryByRole("tablist")).not.toBeInTheDocument();
    expect(within(drawer).getByRole("heading", { name: "基本信息", level: 3 })).toBeVisible();
    expect(within(drawer).getByRole("heading", { name: "分期收款", level: 3 })).toBeVisible();
    expect(within(drawer).getByRole("heading", { name: "经营概览", level: 3 })).toBeVisible();
    const installmentRow = within(drawer).getByText("HS-2026-0010-INS01").closest("tr")!;
    expect(within(installmentRow).getByText("¥100.00").closest("td")).toHaveStyle({ textAlign: "right" });
    expect(within(installmentRow).getByText("¥900.00").closest("td")).toHaveStyle({ textAlign: "right" });
  });

  it("客户详情加载中不展示列表快照字段", async () => {
    let resolveDetail!: (value: unknown) => void;
    vi.mocked(customersApi.detail).mockImplementationOnce(() => new Promise((resolve) => { resolveDetail = resolve; }) as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByRole("status", { name: "正在加载客户详情" })).toBeInTheDocument();
    expect(within(drawer).queryByText("138****8888")).not.toBeInTheDocument();
    resolveDetail({ customer: customers[0], overview: {}, business: [], installments: [], audit: [] });
    await waitFor(() => expect(within(drawer).queryByRole("status", { name: "正在加载客户详情" })).toBeNull());
  });

  it("客户列表支持关键词搜索并把条件传给后端", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.type(screen.getByRole("searchbox", { name: "搜索客户" }), "张三");
    await ui.click(screen.getByRole("button", { name: "搜索客户" }));
    await waitFor(() => expect(vi.mocked(customersApi.page)).toHaveBeenCalledWith({ keyword: "张三", limit: 10, offset: 0 }, { signal: expect.any(AbortSignal) }));
  });

});

// —— 原 CustomersPage.live-fields.test.tsx ——
// 扩展字段（BAS-04）：列表摘要列 / 新建弹窗动态控件 / 详情抽屉停用字段 / 定义接口失败降级。
