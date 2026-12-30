import { useState } from "react";
import { connectionRestored } from "@/shared/reload/recoveryPolicy";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LightProviders, renderLight } from "@fixtures/shared/render";
import { SessionContext, useSession } from "@/shared/state/session";
import { CustomerLeadPanel } from "@/customers/leads/CustomerLeadPanel";
import { CounterpartyPanel } from "@/customers/counterparty/CounterpartyPanel";
import { useCounterpartyList } from "@/customers/counterparty/useCounterpartyList";
import { useCustomerLeadList } from "@/customers/leads/useCustomerLeadList";
import { useCustomerList } from "@/customers/profiles/useCustomerList";
import { useLeadCustomerSearch } from "@/customers/leads/useLeadCustomerSearch";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { leadsApi } from "@/shared/api/leads.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { Customer, Lead } from "@/shared/api/types/customers";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { optionSet, pageResponse } from "@fixtures/shared/api/api-responses";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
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
vi.mock("@/shared/api/stocks.api");;

const customers: Customer[] = [
  { id: 1, customer_no: "C-1", display_name: "张三", status: "ACTIVE" },
];

const leads: Lead[] = [
  { id: 1, lead_no: "LD-1", customer_id: 1, customer_display_name: "张三", request_type: "FIND_ACCOUNT", budget: "100.00", target: "找一个号", status: "OPEN", revision: "r1" },
  { id: 2, lead_no: "LD-2", customer_id: 1, customer_display_name: "张三", request_type: "SELL_ACCOUNT", budget: null, target: "卖个号", status: "CLOSED" },
];

let ui: ReturnType<typeof userEvent.setup>;

function LeadPanelWithPermissions({ grants }: { grants: string[] }) {
  const session = useSession();
  const permissions = new Set(grants);
  return <SessionContext.Provider value={{ ...session, permissions, can: code => permissions.has(code) }}>
    <CustomerLeadPanel />
  </SessionContext.Provider>;
}

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  clearOptionSetsCache();
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(leadsApi.orderOptions).mockResolvedValue(["HS0001"]);
  vi.mocked(leadsApi.page).mockResolvedValue(pageResponse(leads));
  vi.mocked(leadsApi.get).mockImplementation(async (id) => leads.find((row) => row.id === id)!);
  vi.mocked(leadsApi.summary).mockResolvedValue({ total_count: 2, open_count: 1 });
  vi.mocked(customersApi.options).mockResolvedValue(customers);
  vi.mocked(leadsApi.create).mockResolvedValue(leads[0]);
  vi.mocked(leadsApi.close).mockResolvedValue(leads[0]);
  vi.mocked(leadsApi.convert).mockResolvedValue(leads[0]);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "管理员", is_active: true },
  ]);
  vi.spyOn(message, "success").mockReturnValue(undefined as never);
  vi.spyOn(message, "error").mockReturnValue(undefined as never);
});

describe("客户需求双端权限", () => {
  it.each([true, false])("已删除的需求类型可保留但不可重新选择（有可选类型 %s）", async (hasCurrent) => {
    const historical = { ...leads[0], request_type: "OLD_RENT" };
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([historical]));
    vi.mocked(leadsApi.update).mockResolvedValue(historical);
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "LEAD_TYPE", options: hasCurrent ? [{ value: "FIND_ACCOUNT", label: "找号" }] : [] }),
      optionSet({ code: "OPTION_ITEM_ARCHIVE", options: [{ value: "LEAD_TYPE:OLD_RENT", label: "历史租号" }] }),
    ] });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(await modal.findByText("历史租号")).toBeVisible();
    if (hasCurrent) {
      await ui.click(modal.getByLabelText("需求类型"));
      await ui.click(await screen.findByText("找号", { selector: ".ant-select-item-option-content" }));
      await ui.click(modal.getByLabelText("需求类型"));
      await ui.click(await screen.findByText("历史租号", { selector: ".ant-select-item-option-content" }));
      await ui.keyboard("{Escape}");
    }
    await ui.type(modal.getByLabelText("需求备注"), "补录");
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({
      note: "补录", request_type: hasCurrent ? "FIND_ACCOUNT" : "OLD_RENT",
    })));
  });

  it("仅有需求编辑权时保留客户和关联订单，仍能保存备注", async () => {
    const converted = { ...leads[0], status: "CONVERTED", converted_order_id: 10, converted_order_no: "HS0001" };
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([converted]));
    renderLight(<LeadPanelWithPermissions grants={["lead.read", "lead.update", "customer.read", "order.read"]} />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.queryByLabelText("修改关联订单")).toBeNull();
    expect(modal.queryByRole("combobox", { name: "客户" })).toBeNull();
    expect(modal.getByText("HS0001")).toBeVisible();
    await ui.type(modal.getByLabelText("需求备注"), "已核对");
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({ note: "已核对" })));
    const payload = vi.mocked(leadsApi.update).mock.lastCall![1];
    expect(payload).not.toHaveProperty("customer_id");
    expect(payload).not.toHaveProperty("conversion");
    expect(leadsApi.orderOptions).not.toHaveBeenCalled();
  });

  it("无客户查看权时不展示补录或选择客户，客户必填时说明原因", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], customer_id: null, customer_display_name: "" }]));
    renderLight(<LeadPanelWithPermissions grants={["lead.read", "lead.create", "lead.convert"]} />, { user: "admin" });
    await screen.findByText("LD-1");
    expect(screen.queryByRole("button", { name: "转单" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "新增需求" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.queryByRole("combobox", { name: "客户" })).toBeNull();
    expect(await modal.findByText(/客户档案查看权限/)).toBeVisible();
    expect(modal.getByRole("button", { name: "创建需求" })).toBeDisabled();
    expect(customersApi.options).not.toHaveBeenCalled();
  });

  it("无客户查看权时编辑普通需求仅提交可编辑资料", async () => {
    renderLight(<LeadPanelWithPermissions grants={["lead.read", "lead.update"]} />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.queryByRole("combobox", { name: "客户" })).toBeNull();
    await ui.type(modal.getByLabelText("需求备注"), "普通编辑");
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({ note: "普通编辑" })));
    expect(vi.mocked(leadsApi.update).mock.lastCall![1]).not.toHaveProperty("customer_id");
    expect(customersApi.options).not.toHaveBeenCalled();
  });

  it.each([
    ["admin", true], ["operator", true], ["employee", false], ["finance", false], ["auditor", false],
  ] as const)("%s 在手机和电脑上的新增及处理权限一致", async (role, allowed) => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia");
    for (const mobile of [false, true]) {
      matchMedia.mockImplementation((query) => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
      const view = renderLight(<CustomerLeadPanel />, { user: role });
      const item = await screen.findByText("LD-1");
      expect(Boolean(screen.queryByRole("button", { name: mobile ? "新建" : "新增需求" }))).toBe(allowed);
      if (mobile) await ui.click(item.closest("button")!);
      const area = mobile ? (await screen.findByText("需求详情")).closest("section")! : item.closest("tr")!;
      if (mobile) await within(await screen.findByRole("region", { name: "需求详情" })).findByText("找一个号");
      expect(Boolean(within(area).queryByRole("button", { name: "转单" }))).toBe(allowed);
      expect(Boolean(within(area).queryByRole("button", { name: "关闭" }))).toBe(allowed);
      view.unmount();
    }
    matchMedia.mockRestore();
  });
});

describe("合作方双端权限", () => {
  it.each(["admin", "operator", "employee", "finance", "auditor"] as const)("%s 在手机和电脑上的合作方操作权限一致", async (role) => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([
      { id: 11, counterparty_no: "CP-11", display_name: "同行甲", type: "PEER", status: "ACTIVE" },
    ]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ id: 11, counterparty_no: "CP-11", display_name: "同行甲", type: "PEER", status: "ACTIVE" });
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia");
    for (const mobile of [false, true]) {
      matchMedia.mockImplementation((query) => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
      const view = renderLight(<CounterpartyPanel />, { user: role });
      const item = await screen.findByText("CP-11");
      expect(Boolean(screen.queryByRole("button", { name: mobile ? "新建" : "新建合作方" }))).toBe(role === "admin");
      if (mobile) await ui.click(item.closest("button")!);
      const row = mobile ? (await screen.findByText("合作方详情")).closest("section")! : item.closest("tr")!;
      if (mobile) {
        await screen.findByText("合作方编号");
        expect(within(row).queryByRole("button", { name: /^(编辑|合并|拉黑)$/ })).toBeNull();
        const trigger = within(row).queryByRole("button", { name: "操作" });
        expect(Boolean(trigger)).toBe(role === "admin");
        if (trigger) {
          await ui.click(trigger);
          const menu = within(await screen.findByRole("menu"));
          expect(menu.getAllByRole("menuitem").map(item => item.textContent)).toEqual(["编辑", "合并", "拉黑"]);
        }
      } else {
        expect(within(row).getByRole("button", { name: "详情" })).toBeInTheDocument();
        expect(Boolean(within(row).queryByRole("button", { name: "编辑" }))).toBe(role === "admin");
        expect(Boolean(within(row).queryByRole("button", { name: "拉黑" }))).toBe(role === "admin");
      }
      view.unmount();
    }
    matchMedia.mockRestore();
  });
});

describe("客户中心工具栏搜索", () => {
  it("合作方筛选无结果时可清空条件并恢复列表", async () => {
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => pageResponse(params?.keyword ? [] : [
      { id: 11, counterparty_no: "CP-11", display_name: "同行甲", type: "PEER", status: "ACTIVE" },
    ]));
    renderLight(<CounterpartyPanel />, { user: "admin" });
    await screen.findByText("CP-11");
    await ui.type(screen.getByRole("searchbox", { name: "搜索合作方" }), "不存在{enter}");
    expect(await screen.findByText("没有符合条件的合作方，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空合作方筛选条件" }));
    expect(await screen.findByText("CP-11")).toBeVisible();
  });

  it("需求筛选无结果时可清空条件并恢复列表", async () => {
    vi.mocked(leadsApi.page).mockImplementation(async (params) => pageResponse(params?.keyword ? [] : leads));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-1");
    await ui.type(screen.getByRole("searchbox", { name: "搜索客户需求" }), "不存在{enter}");
    expect(await screen.findByText("没有符合条件的客户需求，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空需求筛选条件" }));
    expect(await screen.findByText("LD-1")).toBeVisible();
  });
  it.each([false, true])("待办无结果时清空需求筛选不重新带入隐藏的创建日期，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: mobile && query.includes("max-width: 640px") }));
    vi.mocked(leadsApi.page).mockImplementation(async params => pageResponse(params?.todo || params?.created_from ? [] : leads));
    function Panel() {
      const [period, setPeriod] = useState<{ from: string; to: string } | null>({ from: "2026-10-01", to: "2026-10-31" });
      return <CustomerLeadPanel createdPeriod={period} onClearCreatedPeriod={() => setPeriod(null)} />;
    }
    renderLight(<Panel />, { user: "admin" });
    await ui.click(await screen.findByText("我的待办"));
    await screen.findByText("未排期");
    await ui.click(await screen.findByRole("button", { name: "清空需求筛选条件" }));
    expect(vi.mocked(leadsApi.page).mock.lastCall?.[0]).not.toHaveProperty("created_from");
    expect(vi.mocked(leadsApi.summary).mock.lastCall?.[0]).not.toHaveProperty("created_from");
    expect(await screen.findByText("LD-1")).toBeVisible();
  });

  it("点击待跟进并清除时保留关键词和建档日期", async () => {
    const period = { from: "2026-12-01", to: "2026-12-25" };
    renderLight(<CustomerLeadPanel createdPeriod={period} />, { user: "admin" });
    await screen.findByText("LD-1");
    await ui.type(screen.getByRole("searchbox", { name: "搜索客户需求" }), "张三{enter}");
    await ui.click(screen.getByRole("button", { name: /待跟进.*1/ }));
    const filters = { keyword: "张三", created_from: period.from, created_to: period.to, offset: 0 };
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ ...filters, status: "OPEN" }), { signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("button", { name: "清除待跟进筛选" }));
    await waitFor(() => {
      const params = vi.mocked(leadsApi.page).mock.lastCall?.[0];
      expect(params).toMatchObject(filters);
      expect(params).not.toHaveProperty("status");
    });
  });

  it("手机需求区分待关联客户、待关联订单和已配置的待跟进状态，利润为零与未核算分别展示", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "LEAD_STATUS", options: [{ value: "OPEN", label: "跟进中" }],
    })] });
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([
      { ...leads[0], customer_id: null, customer_display_name: "", pending_conversion: true, order_profit: null },
      { ...leads[0], id: 2, lead_no: "LD-2", pending_conversion: true },
      { ...leads[0], id: 3, lead_no: "LD-3", order_profit: "0.00" },
      { ...leads[0], id: 4, lead_no: "LD-4", status: "CONVERTED", order_profit: "0.00" },
    ]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const unlinked = await screen.findByRole("button", { name: /LD-1/ });
    expect(unlinked).not.toHaveTextContent(/null|undefined/);
    expect(unlinked).toHaveTextContent("待关联客户");
    expect(unlinked).not.toHaveTextContent("订单利润");
    expect(unlinked).toHaveTextContent("找一个号");
    expect(unlinked).toHaveTextContent(/预算\s*¥100.00/);
    expect(screen.getByRole("button", { name: /LD-2/ })).toHaveTextContent("待关联订单");
    const open = await screen.findByRole("button", { name: /跟进中.*LD-3|LD-3.*跟进中/ });
    expect(open).not.toHaveTextContent("订单利润");
    expect(screen.getByRole("button", { name: /LD-4/ })).toHaveTextContent(/订单利润\s*¥0\.00/);
  });

  it("手机需求状态字典缺失时列表和详情都显示待跟进", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [] });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = await screen.findByRole("button", { name: /LD-1/ });
    expect(row).toHaveTextContent("待跟进");
    await ui.click(row);
    const detail = (await within(await screen.findByRole("region", { name: "需求详情" })).findByText("找一个号")).closest("section")!;
    expect(within(detail).getByText("待跟进")).toBeVisible();
  });

  it("手机直接查看需求详情就按配置显示扩展选项和历史值，保留零预算", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    vi.mocked(leadsApi.get).mockResolvedValue({ ...leads[0], budget: "0.00", extra_values: { server: "WX", history: "旧值" } });
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{
      id: 1, order_type_code: "LEAD", field_key: "server", label: "所在区服", field_type: "SELECT",
      options: [{ label: "微信区", value: "WX" }], required: false, is_active: true, sort_order: 10, locked: false, is_custom: true, note: null,
    }] as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /LD-1/ }));
    const detail = within(await screen.findByRole("region", { name: "需求详情" }));
    expect(await detail.findByText("微信区")).toBeVisible();
    expect(detail.getByText("所在区服")).toBeVisible();
    expect(detail.getByText("history（已删除）")).toBeVisible();
    expect(detail.getByText("旧值")).toBeVisible();
    expect(detail.getByText("¥0.00")).toBeVisible();
  });

  it("手机需求详情按状态和权限显示操作", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click((await screen.findByText("LD-2")).closest("button")!);
    await within(await screen.findByRole("region", { name: "需求详情" })).findByText("卖个号");
    expect(screen.queryByRole("button", { name: "转单" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
    const detailSignal = vi.mocked(leadsApi.get).mock.lastCall?.[2];
    const historySignal = vi.mocked(leadsApi.history).mock.lastCall?.[2];
    expect(detailSignal?.aborted).toBe(false);
    expect(historySignal?.aborted).toBe(false);
    await ui.click(screen.getByRole("button", { name: "返回需求列表" }));
    expect(detailSignal?.aborted).toBe(true);
    expect(historySignal?.aborted).toBe(true);
    await ui.click((await screen.findByText("LD-1")).closest("button")!);
    await within(await screen.findByRole("region", { name: "需求详情" })).findByText("找一个号");
    expect(screen.getByRole("button", { name: "转单" })).toBeVisible();
    expect(screen.getByRole("button", { name: "关闭" })).toBeVisible();
  });

  it("待处理需求显示待跟进，关闭需求显示已关闭", async () => {
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const openRow = (await screen.findByText("LD-1")).closest("tr") as HTMLElement;
    const closedRow = screen.getByText("LD-2").closest("tr") as HTMLElement;
    expect(within(openRow).getByText("待跟进")).toBeVisible();
    expect(within(closedRow).getByText("已关闭")).toBeVisible();
  });
  it("桌面合作方列表显示累计利润", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([
      { id: 11, counterparty_no: "CP-11", display_name: "同行甲", type: "PEER", status: "ACTIVE", cumulative_profit: "1017.00" },
    ]));
    renderLight(<CounterpartyPanel />, { user: "admin" });
    const row = (await screen.findByText("CP-11")).closest("tr")!;
    expect(screen.getByRole("columnheader", { name: "累计利润" })).toBeVisible();
    expect(within(row).getByText("1,017.00")).toBeVisible();
  });

  it("桌面需求列表显示订单利润和无关联订单的占位符", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([
      { ...leads[0], order_profit: "352.00" },
      { ...leads[1], order_profit: null },
    ]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const converted = (await screen.findByText("LD-1")).closest("tr")!;
    const closed = screen.getByText("LD-2").closest("tr")!;
    expect(screen.getByRole("columnheader", { name: "订单利润" })).toBeVisible();
    expect(within(converted).getByText("352.00")).toBeVisible();
    expect(within(closed).getByText("—")).toBeVisible();
  });
  it("客户导出同帧触发只发送一次并可在失败后重试", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(customersApi.exportCsv).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const { result } = renderHook(() => useCustomerList({ active: false }));
    let first!: Promise<void>;
    act(() => { first = result.current.exportCustomers(); void result.current.exportCustomers(); });
    expect(customersApi.exportCsv).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("导出失败")); await first; });
    vi.mocked(customersApi.exportCsv).mockRejectedValueOnce(new Error("再次失败"));
    await act(async () => { await result.current.exportCustomers(); });
    expect(customersApi.exportCsv).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["新增", "新增需求", "创建需求"],
    ["关闭", "关闭", "确认关闭"],
    ["转单", "转单", "确认转单"],
  ])("客户需求%s时员工目录失败可重试", async (_action, openLabel, submitLabel) => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工服务不可用")).mockReturnValueOnce(pending);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-1");
    await ui.click(screen.getByRole("button", { name: openLabel }));
    const modal = await screen.findByRole("dialog");
    expect(await within(modal).findByText(/员工目录加载失败/)).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: submitLabel })).toBeDisabled();
    await ui.click(within(modal).getByRole("button", { name: "重新加载" }));
    expect(within(modal).getByRole("button", { name: submitLabel })).toBeDisabled();
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(within(modal).getByRole("button", { name: submitLabel })).toBeEnabled());
  });

  it("切回相同条件时合作方、需求及统计保留内容，后台响应到达后更新", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    const view = renderHook((active: boolean) => ({
      party: useCounterpartyList(active), lead: useCustomerLeadList(active),
    }), { initialProps: true });
    await waitFor(() => {
      expect(view.result.current.party.rows).toEqual([]);
      expect(view.result.current.lead.rows).toHaveLength(2);
      expect(view.result.current.lead.summary?.total_count).toBe(2);
    });
    view.rerender(false);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(counterpartiesApi.page).mockImplementationOnce(async () => {
      await pending;
      return { ...pageResponse([]), total_count: 5 };
    });
    vi.mocked(leadsApi.page).mockImplementationOnce(async () => { await pending; return pageResponse([]); });
    vi.mocked(leadsApi.summary).mockImplementationOnce(async () => {
      await pending;
      return { total_count: 0, open_count: 0 };
    });
    view.rerender(true);
    expect(view.result.current.party.loading).toBe(false);
    expect(view.result.current.lead).toMatchObject({ loading: false, summaryLoading: false, rows: leads });
    await act(async () => release());
    await waitFor(() => {
      expect(view.result.current.party.counts.history).toBe(5);
      expect(view.result.current.lead.rows).toEqual([]);
      expect(view.result.current.lead.summary?.total_count).toBe(0);
    });
  });

  it("客户、合作方与需求保存完成后刷新当前筛选条件", async () => {
    vi.mocked(customersApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(customersApi.summary).mockResolvedValue({ total_count: 0, month_count: 0, today_count: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    const customer = renderHook(() => useCustomerList({ active: true }));
    const counterparty = renderHook(() => useCounterpartyList(true));
    const lead = renderHook(() => useCustomerLeadList(true));
    const previous = [
      vi.mocked(counterpartiesApi.page).mock.lastCall?.[1]?.signal,
      vi.mocked(leadsApi.page).mock.lastCall?.[1]?.signal,
      vi.mocked(leadsApi.summary).mock.lastCall?.[1]?.signal,
    ];
    expect(previous.map(signal => signal?.aborted)).toEqual([false, false, false]);
    const oldRefresh = [customer.result.current.load, counterparty.result.current.load, lead.result.current.load];
    act(() => {
      customer.result.current.setKeyword("新客户筛选");
      counterparty.result.current.setKeyword("新合作方筛选");
      lead.result.current.setKeyword("新需求筛选");
    });
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新需求筛选" }), { signal: expect.any(AbortSignal) }));
    expect(previous.map(signal => signal?.aborted)).toEqual([true, true, true]);
    await act(async () => { await Promise.all(oldRefresh.map((refresh) => refresh())); });
    expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新客户筛选" }), { signal: expect.any(AbortSignal) });
    expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新合作方筛选" }), { signal: expect.any(AbortSignal) });
    expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新需求筛选" }), { signal: expect.any(AbortSignal) });
    expect(leadsApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新需求筛选" }), { signal: expect.any(AbortSignal) });
  });

  it("客户、合作方与需求列表卸载后旧刷新回调不再请求", async () => {
    vi.mocked(customersApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(customersApi.summary).mockResolvedValue({ total_count: 0, month_count: 0, today_count: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    const customer = renderHook(() => useCustomerList({ active: true }));
    const counterparty = renderHook(() => useCounterpartyList(true));
    const lead = renderHook(() => useCustomerLeadList(true));
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalled());
    const calls = [customer.result.current.load, counterparty.result.current.load, lead.result.current.load, lead.result.current.loadList, lead.result.current.loadSummary];
    const before = [customersApi.page, customersApi.summary, counterpartiesApi.page, leadsApi.page, leadsApi.summary].map((api) => vi.mocked(api).mock.calls.length);
    customer.unmount(); counterparty.unmount(); lead.unmount();
    await act(async () => { await Promise.all(calls.map((call) => call())); });
    expect([customersApi.page, customersApi.summary, counterpartiesApi.page, leadsApi.page, leadsApi.summary].map((api) => vi.mocked(api).mock.calls.length)).toEqual(before);
  });

  it("客户、合作方和需求分页数据异常时提示并可重新加载", async () => {
    const invalid = { items: null, total: 0 } as never;
    vi.mocked(customersApi.page).mockResolvedValueOnce(invalid).mockResolvedValue(pageResponse([]));
    vi.mocked(customersApi.summary).mockResolvedValue({ total_count: 0, month_count: 0, today_count: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValueOnce(invalid).mockResolvedValue(pageResponse([]));
    vi.mocked(leadsApi.page).mockResolvedValueOnce(invalid).mockResolvedValue(pageResponse([]));
    const customer = renderHook(() => useCustomerList({ active: true }));
    const counterparty = renderHook(() => useCounterpartyList(true));
    const lead = renderHook(() => useCustomerLeadList(true));
    await waitFor(() => expect([customer.result.current.error?.message, counterparty.result.current.error?.message, lead.result.current.error?.message]).toEqual(Array(3).fill("列表数据不完整，请重新加载")));
    await act(async () => { await Promise.all([customer.result.current.load(), counterparty.result.current.load(), lead.result.current.load()]); });
    expect([customer.result.current.error, counterparty.result.current.error, lead.result.current.error]).toEqual([null, null, null]);
  });

  it("客户列表末页数据减少后返回有效页", async () => {
    vi.mocked(customersApi.summary).mockResolvedValue({ total_count: 0, month_count: 0, today_count: 0 });
    vi.mocked(customersApi.page).mockImplementation(async (params) => pageResponse(
      params?.offset === 10 ? [] : [{ id: 1, customer_no: "CUS-1", display_name: "张三" }] as never,
      { total: 1, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    const customer = renderHook(() => useCustomerList({ active: true }));
    await waitFor(() => expect(customer.result.current.rows?.length).toBe(1));
    act(() => { customer.result.current.setPage(2); });
    await waitFor(() => expect(customer.result.current.page).toBe(1));
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }), { signal: expect.any(AbortSignal) }));
    expect(customer.result.current.rows?.[0]?.customer_no).toBe("CUS-1");
  });

  it("客户统计数据缺失时提示并可重新加载", async () => {
    vi.mocked(customersApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(customersApi.summary).mockResolvedValueOnce({ month_count: 2 } as never).mockResolvedValue({ total_count: 2, month_count: 2, today_count: 1 });
    const customer = renderHook(() => useCustomerList({ active: true }));
    await waitFor(() => expect(customer.result.current.summaryError?.message).toBe("客户统计数据不完整，请重新加载"));
    await act(async () => { await customer.result.current.load(); });
    expect(customer.result.current.summaryError).toBeNull();
    expect(customer.result.current.summary).toEqual({ total_count: 2, month_count: 2, today_count: 1 });
  });

  it("需求客户搜索数据异常时提示并可重试", async () => {
    vi.mocked(customersApi.options).mockResolvedValueOnce(null as never).mockResolvedValueOnce([{ id: 1, display_name: "张三", customer_no: "C-1" }] as never);
    const { result } = renderHook(() => useLeadCustomerSearch(), { wrapper: LightProviders });
    act(() => { result.current.open(); });
    await waitFor(() => expect(result.current.error?.message).toBe("客户选项数据不完整，请重新加载"));
    expect(result.current.customers).toEqual([]);
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.customers[0]?.display_name).toBe("张三"));
    expect(result.current.error).toBeNull();
  });

  it("需求客户搜索卸载后旧回调不再请求", async () => {
    vi.mocked(customersApi.options).mockClear();
    const { result, unmount } = renderHook(() => useLeadCustomerSearch(), { wrapper: LightProviders });
    const { open, retry, schedule } = result.current;
    unmount();
    act(() => { open(); retry(); schedule("张三"); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(customersApi.options).not.toHaveBeenCalled();
  });

  it("合作方按关键词查询，并将日历放在搜索之后", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    renderLight(<CounterpartyPanel createdPicker={<span data-testid="toolbar-date">日期</span>} />, { user: "admin" });
    const search = await screen.findByRole("searchbox", { name: "搜索合作方" });
    expect(screen.getByRole("button", { name: "搜索合作方" })).toBeInTheDocument();
    expect(search.compareDocumentPosition(screen.getByTestId("toolbar-date")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await ui.type(search, "同行甲{enter}");
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "同行甲", offset: 0 }), { signal: expect.any(AbortSignal) }));
    await ui.clear(search);
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.not.objectContaining({ keyword: expect.anything() }), { signal: expect.any(AbortSignal) }));
  });

  it("需求池按关键词查询列表和统计，并将日历放在搜索之后", async () => {
    renderLight(<CustomerLeadPanel createdPicker={<span data-testid="toolbar-date">日期</span>} />, { user: "admin" });
    const search = await screen.findByRole("searchbox", { name: "搜索客户需求" });
    expect(screen.getByRole("button", { name: "搜索客户需求" })).toBeInTheDocument();
    expect(search.compareDocumentPosition(screen.getByTestId("toolbar-date")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await ui.type(search, "张三{enter}");
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "张三", offset: 0 }), { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(leadsApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "张三" }), { signal: expect.any(AbortSignal) }));
  });
});

describe("CustomerLeadPanel：客户需求池", () => {
  it("手机需求详情显示转化订单编号，原订单不可见时保留普通编辑", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    const converted = { ...leads[0], status: "CONVERTED", converted_order_id: 10, converted_order_no: "HS0010", converted_order_cancelled: true };
    vi.mocked(leadsApi.get).mockResolvedValueOnce(converted).mockResolvedValueOnce({ ...converted, converted_order_no: null });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /LD-1/ }));
    const detail = within(await screen.findByRole("region", { name: "需求详情" }));
    expect(await detail.findByText("HS0010")).toBeVisible();
    expect(detail.getByText("已取消")).toBeVisible();
    expect(detail.getByRole("button", { name: "复制订单编号" })).toBeEnabled();
    await ui.click(detail.getByRole("button", { name: "返回需求列表" }));
    await ui.click(await screen.findByRole("button", { name: /LD-1/ }));
    const restricted = within(await screen.findByRole("region", { name: "需求详情" }));
    await ui.click(await restricted.findByRole("button", { name: "编辑" }));
    expect(restricted.queryByText("已取消")).toBeNull();
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.queryByLabelText("修改关联订单")).toBeNull();
    expect(modal.queryByRole("combobox", { name: "客户" })).toBeNull();
    expect(modal.getByLabelText("需求备注")).toBeEnabled();
  });

  it("已转化需求只更换客户也重验原订单并列出新旧客户供确认", async () => {
    const converted = { ...leads[0], status: "CONVERTED", converted_order_id: 10, converted_order_no: "HS0001" };
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([converted]));
    vi.mocked(customersApi.options).mockResolvedValue([...customers, { id: 2, customer_no: "C-2", display_name: "李四" }]);
    vi.mocked(leadsApi.update).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {
      message: "订单未关联此客户", details: { requires_confirmation: true, order_no: "HS0001", lead_id: 1, customer_id: 2 },
    } } }).mockResolvedValueOnce({ ...converted, customer_id: 2, customer_display_name: "李四" });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.click(modal.getByLabelText("客户").closest(".ant-select-selector")!);
    await ui.click(await screen.findByText("C-2 · 李四", { selector: ".ant-select-item-option-content" }));
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    const checkbox = await modal.findByRole("checkbox");
    expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({
      customer_id: 2, expected_revision: "r1", conversion: { expected_order_id: 10, order_no: "HS0001" },
    }));
    expect(checkbox).toHaveAccessibleName(/张三.*李四.*HS0001/);
    await ui.click(checkbox);
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenLastCalledWith(1, expect.objectContaining({
      conversion: { order_no: "HS0001", expected_order_id: 10, confirmed_order_no: "HS0001", confirmed_customer_id: 2 },
    })));
  });

  it("手机已转化需求内新建客户，改来源后重新核对订单并确认对应草稿", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    const converted = { ...leads[0], status: "CONVERTED", converted_order_id: 10, converted_order_no: "HS0001" };
    vi.mocked(leadsApi.get).mockResolvedValue(converted);
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "LEAD_TYPE", options: [{ value: "FIND_ACCOUNT", label: "找号" }] }),
      optionSet({ code: "CUSTOMER_SOURCE", options: [{ value: "INTRO", label: "朋友介绍" }, { value: "SHOP", label: "门店" }] }),
    ] });
    const conflict = { isAxiosError: true, response: { status: 409, data: {
      message: "请核对后确认跨客户转单", details: { requires_confirmation: true, order_no: "HS0001", lead_id: 1, customer_id: 5 },
    } } };
    vi.mocked(leadsApi.update).mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict).mockResolvedValueOnce(converted);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /LD-1/ }));
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.type(modal.getByLabelText("客户"), "新客户乙");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户乙" }));
    await ui.click(modal.getByLabelText("客户来源"));
    await ui.click(await screen.findByText("朋友介绍", { selector: ".ant-select-item-option-content" }));
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await ui.click(await modal.findByRole("checkbox", { name: /张三.*新客户乙.*HS0001/ }));
    await ui.click(modal.getByLabelText("客户来源"));
    await ui.click(await screen.findByText("门店", { selector: ".ant-select-item-option-content" }));
    expect(modal.queryByRole("checkbox")).toBeNull();
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await ui.click(await modal.findByRole("checkbox", { name: /新客户乙/ }));
    expect(vi.mocked(leadsApi.update).mock.lastCall![1].conversion).toEqual({ order_no: "HS0001", expected_order_id: 10 });
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledTimes(3));
    const draft = { display_name: "新客户乙", source: "SHOP" };
    expect(leadsApi.update).toHaveBeenLastCalledWith(1, expect.objectContaining({
      customer_input: draft, expected_revision: "r1",
      conversion: { order_no: "HS0001", expected_order_id: 10, confirmed_order_no: "HS0001", confirmed_customer_input: draft },
    }));
  });

  it.each([false, true])("认领按当前列表版本提交，内容已变化时刷新待办且不提示成功（手机 %s）", async mobile => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: mobile && query.includes("(max-width: 640px)") }));
    let current = leads[0];
    vi.mocked(leadsApi.page).mockImplementation(async () => pageResponse([current]));
    vi.mocked(leadsApi.claim).mockImplementationOnce(async () => {
      current = { ...current, target: "更新后的需求", revision: "r2" };
      throw new Error("需求资料已变化，请刷新后重新核对");
    }).mockResolvedValueOnce({ ...current, followup_user_id: 1 });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByText("未分配待跟进"));
    await ui.click(await screen.findByRole("button", { name: "我来跟进" }));
    expect(await screen.findByText(/需求资料已变化/)).toBeVisible();
    expect(leadsApi.claim).toHaveBeenCalledWith(1, "r1");
    expect(message.success).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "我来跟进" }));
    await waitFor(() => expect(leadsApi.claim).toHaveBeenLastCalledWith(1, "r2"));
  });

  it("手机从未排期详情约日期后隐藏首次排期入口并可返回刷新后的列表", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("(max-width: 640px)") }));
    const original = { ...leads[0], followup_user_id: 1, next_followup_date: null };
    let current: Lead = original;
    vi.mocked(leadsApi.page).mockImplementation(async params => pageResponse(params?.todo === "UNDATED" && current.next_followup_date ? [] : [current]));
    vi.mocked(leadsApi.get).mockImplementation(async () => current);
    vi.mocked(leadsApi.schedule).mockImplementation(async (_, date) => {
      current = { ...original, next_followup_date: date, revision: "r2" };
      return current;
    });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByText("我的待办"));
    await ui.click(await screen.findByText("未排期"));
    await ui.click(await screen.findByRole("button", { name: "LD-1" }));
    const detail = within(await screen.findByRole("region", { name: "需求详情" }));
    await ui.click(await detail.findByRole("button", { name: "约日期" }));
    const dialog = within(await screen.findByRole("dialog"));
    await ui.click(dialog.getByLabelText("下次跟进日期"));
    await ui.selectOptions(await screen.findByLabelText("年份"), "2027");
    await ui.selectOptions(screen.getByLabelText("月份"), "0");
    await ui.click(screen.getByLabelText("2027-01-10"));
    await ui.click(dialog.getByRole("button", { name: "保存日期" }));
    await screen.findByText("2027-01-10");
    const refreshed = within(screen.getByRole("region", { name: "需求详情" }));
    expect(refreshed.queryByRole("button", { name: "约日期" })).toBeNull();
    expect(refreshed.getByRole("button", { name: "记跟进" })).toBeEnabled();
    await ui.click(refreshed.getByRole("button", { name: "返回需求列表" }));
    expect(await screen.findByText("没有符合条件的客户需求，请调整筛选条件")).toBeVisible();
    expect(screen.queryByText("LD-1")).toBeNull();
  });

  it("已转化需求可搜索系统订单并修改关联", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], status: "CONVERTED", converted_order_id: 10,
      converted_order_no: "HS0001", converted_order_cancelled: true }]));
    vi.mocked(leadsApi.orderOptions).mockResolvedValue(["HS0002"]);
    vi.mocked(leadsApi.update).mockResolvedValue({ ...leads[0], status: "CONVERTED", converted_order_id: 11 });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", { name: "编辑客户需求" });
    expect(within(dialog).getByText("已取消")).toBeVisible();
    expect(within(dialog).getByText("HS0001")).toBeVisible();
    await ui.type(within(dialog).getByLabelText("修改关联订单"), "HS0002");
    await ui.click(await screen.findByText(/HS0002/, { selector: ".ant-select-item-option-content" }));
    await ui.click(within(dialog).getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({ conversion: { order_no: "HS0002", expected_order_id: 10 } })));
  });
  it("修改转单关联其他客户订单时需再次确认", async () => {
    const conflict = { isAxiosError: true, response: { status: 409, data: { message: "订单未关联此客户",
      details: { requires_confirmation: true, order_no: "HS0099", lead_id: 1 } } } };
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], status: "CONVERTED", converted_order_id: 10, converted_order_no: "HS0001" }]));
    vi.mocked(leadsApi.update).mockRejectedValueOnce(conflict).mockResolvedValueOnce({ ...leads[0], status: "CONVERTED", converted_order_id: 11 });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const modal = within(await screen.findByRole("dialog", { name: "编辑客户需求" }));
    await ui.type(modal.getByLabelText("修改关联订单"), "HS0099");
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await ui.click(await modal.findByRole("checkbox"));
    await ui.click(modal.getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ conversion: { order_no: "HS0099", expected_order_id: 10, confirmed_order_no: "HS0099", confirmed_customer_id: 1 } })));
  });
  it.each(["CLOSED", "CONVERTED"])("%s 的需求可以编辑并保存备注", async (status) => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], status }]));
    vi.mocked(leadsApi.update).mockResolvedValue({ ...leads[0], status });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const modal = (await screen.findByText("编辑客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("需求备注"), "补充说明");
    await ui.click(within(modal).getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({ note: "补充说明" })));
  });
  it("需求池可搜索并新建客户，目标和备注各占整行", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "LEAD_TYPE", options: [{ value: "FIND_ACCOUNT", label: "找号" }] }),
      optionSet({ code: "CUSTOMER_SOURCE", options: [{ value: "INTRO", label: "朋友介绍" }] }),
    ] });
    clearOptionSetsCache();
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByLabelText("预算").compareDocumentPosition(within(modal).getByLabelText("操作人")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(modal).getByLabelText("操作人").compareDocumentPosition(within(modal).getByLabelText("需求目标")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(modal).getByLabelText("需求目标").closest(".ant-form-item")).toHaveClass("business-registration-section__field--full");
    expect(within(modal).getByLabelText("需求备注").closest(".ant-form-item")).toHaveClass("business-registration-section__field--full");
    await ui.type(within(modal).getByLabelText("客户"), "新客户甲");
    await ui.click(await screen.findByRole("button", { name: "新建客户：新客户甲" }));
    await ui.click(within(modal).getByLabelText("客户来源"));
    await ui.click(await screen.findByText("朋友介绍", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByLabelText("需求类型"));
    await ui.click(await screen.findByText("找号", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("需求目标"), "找号");
    await ui.click(within(modal).getByRole("button", { name: "创建需求" }));
    await waitFor(() => expect(leadsApi.create).toHaveBeenCalledWith(expect.objectContaining({ customer_input: { display_name: "新客户甲", source: "INTRO" } }), expect.any(String)));
  });
  it("新增需求可通过后端搜索选择客户", async () => {
    vi.mocked(customersApi.options).mockImplementation(async (keyword) => keyword === "后续客户"
      ? [{ id: 2, customer_no: "C-LATER", display_name: "后续客户" }]
      : []);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("客户"), "后续客户");
    await ui.click(await screen.findByText("C-LATER · 后续客户", { selector: ".ant-select-item-option-content" }));
    expect(within(modal).getByText("C-LATER · 后续客户", { selector: ".ant-select-selection-item" })).toBeInTheDocument();
  });

  it("新增需求允许停用核心字段并保存", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 1, order_type_code: "LEAD", field_key: "customer_id", label: "关联客户", field_type: "SELECT", required: false, is_active: false },
      { id: 2, order_type_code: "LEAD", field_key: "request_type", label: "需求类别", field_type: "SELECT", required: false, is_active: false },
      { id: 3, order_type_code: "LEAD", field_key: "target", label: "具体目标", field_type: "TEXT", required: false, is_active: false },
    ] as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await waitFor(() => expect(within(modal).queryByLabelText("关联客户")).not.toBeInTheDocument());
    expect(within(modal).queryByLabelText("需求类别")).not.toBeInTheDocument();
    expect(within(modal).queryByLabelText("具体目标")).not.toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: "创建需求" }));
    await waitFor(() => expect(leadsApi.create).toHaveBeenCalled());
  });

  it("缺失客户的需求可从列表补关联客户", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], customer_id: null, customer_display_name: "" }]));
    vi.mocked(leadsApi.update).mockResolvedValue(leads[0]);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    expect(within(row).getByText("待关联客户")).toBeVisible();
    await ui.click(within(row).getByRole("button", { name: "补资料" }));
    const modal = (await screen.findByText("补充需求资料")).closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByLabelText("客户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByRole("button", { name: "保存资料" }));
    await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(1, expect.objectContaining({ customer_id: 1 })));
  });
  it("新增需求时立即打开表单并等待客户名单", async () => {
    let finish!: (value: Customer[]) => void;
    const pending = new Promise<Customer[]>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.options).mockReturnValueOnce(pending);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-1");
    expect(customersApi.options).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    expect(customersApi.options).toHaveBeenCalledWith("");
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByRole("button", { name: "创建需求" })).toBeDisabled();
    await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith("LEAD", true));
    await act(async () => finish(customers));
    await waitFor(() => expect(within(modal).getByRole("button", { name: "创建需求" })).toBeEnabled());
  });

  it("关闭后重新打开需求表单时忽略旧名单请求", async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<Customer[]>((_resolve, reject) => { fail = reject; });
    vi.mocked(customersApi.options).mockReturnValueOnce(pending);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    await ui.click(screen.getByRole("button", { name: "新增需求" }));
    const reopened = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await waitFor(() => expect(within(reopened).getByRole("button", { name: "创建需求" })).toBeEnabled());
    await act(async () => { fail(new Error("旧名单失败")); await pending.catch(() => undefined); });
    expect(within(reopened).getByRole("button", { name: "创建需求" })).toBeEnabled();
    expect(screen.queryByText(/旧名单失败/)).not.toBeInTheDocument();
  });

  it("统计未返回时先显示需求列表及分页总数", async () => {
    let finish!: (value: { total_count: number; open_count: number }) => void;
    const pending = new Promise<{ total_count: number; open_count: number }>((resolve) => { finish = resolve; });
    vi.mocked(leadsApi.summary).mockReturnValueOnce(pending);
    vi.mocked(leadsApi.page).mockResolvedValueOnce(pageResponse(leads, { total: 11, limit: 10 }));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("LD-1")).toBeVisible();
    expect(screen.getByTitle("2")).toBeVisible();
    expect(screen.getByText("需求总数").closest(".ui-stat")).toHaveTextContent("-");
    await ui.click(screen.getByTitle("2"));
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 10 }), { signal: expect.any(AbortSignal) }));
    expect(leadsApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ total_count: 11, open_count: 3 }); await pending; });
    expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("3");
  });

  it("需求汇总缺失统计字段时提示错误而不显示零", async () => {
    vi.mocked(leadsApi.summary).mockResolvedValueOnce({ total_count: 2 } as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("客户需求统计数据不完整，请重新加载")).toBeInTheDocument();
    expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
    expect(screen.getByText("LD-1")).toBeInTheDocument();
  });

  it("当前末页的数据被移除后回到仍有数据的页", async () => {
    let closed = false;
    const last = { ...leads[0], id: 3, lead_no: "LD-LAST" };
    vi.mocked(leadsApi.page).mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      return pageResponse(offset ? (closed ? [] : [last]) : [leads[0]], { total: closed ? 10 : 11, offset, limit: 10 });
    });
    vi.mocked(leadsApi.close).mockImplementation(async () => { closed = true; return last; });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-1");
    await ui.click(screen.getByTitle("2"));
    const row = (await screen.findByText("LD-LAST")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "关闭" }));
    const modal = screen.getByText("关闭客户需求").closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("关闭原因"), "客户取消");
    await ui.click(within(modal).getByRole("button", { name: "确认关闭" }));
    await waitFor(() => expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }), { signal: expect.any(AbortSignal) }));
    expect(await screen.findByText("LD-1")).toBeVisible();
  });

  it("统计失败时保留需求列表并允许重试", async () => {
    vi.mocked(leadsApi.summary).mockRejectedValueOnce(new Error("需求统计读取失败"))
      .mockResolvedValueOnce({ total_count: 2, open_count: 1 });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("LD-1")).toBeVisible();
    expect(await screen.findByText(/需求统计读取失败/)).toBeVisible();
    expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("1"));
  });

  it("新建需求自动带出配置的默认类型", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "LEAD_TYPE", options: [{ value: "SELL_ACCOUNT", label: "卖号", is_default: true }],
    })] });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = await screen.findByRole("dialog", { name: "新增客户需求" });
    expect(await within(modal).findByText("卖号")).toBeVisible();
  });

  it("登记下拉和列表使用同一需求类型名称", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "LEAD_TYPE", editable: false, options: [{ value: "FIND_ACCOUNT", label: "定向找号" }],
    })] });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("定向找号")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "新增需求" }));
    const modal = await screen.findByRole("dialog", { name: "新增客户需求" });
    await ui.click(within(modal).getByLabelText("需求类型"));
    expect(await screen.findByText("定向找号", { selector: ".ant-select-item-option-content" })).toBeVisible();
  });

  it("需求建档请求进行时快速重复提交只创建一次", async () => {
    let finish!: (value: Lead) => void;
    const pending = new Promise<Lead>((resolve) => { finish = resolve; });
    vi.mocked(leadsApi.create).mockReturnValueOnce(pending);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByLabelText("客户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByLabelText("需求类型").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("找号", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("需求目标"), "需求测试");
    const form = modal.querySelector("form") as HTMLFormElement;
    await act(async () => { fireEvent.submit(form); });
    await waitFor(() => expect(leadsApi.create).toHaveBeenCalledTimes(1));
    try {
      expect(within(modal).getByLabelText("需求目标")).toBeDisabled();
      await act(async () => { fireEvent.submit(form); });
      expect(leadsApi.create).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finish(leads[0]); await pending; });
    }
  });

  it("需求建档成功后取消尚未发出的客户搜索", async () => {
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByLabelText("客户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByLabelText("需求类型").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("找号", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("需求目标"), "需求测试");
    await act(async () => {
      fireEvent.change(within(modal).getByLabelText("客户"), { target: { value: "待取消的搜索" } });
      fireEvent.submit(modal.querySelector("form") as HTMLFormElement);
    });
    await waitFor(() => expect(leadsApi.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("新增客户需求")).not.toBeInTheDocument());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(customersApi.options).not.toHaveBeenCalledWith("待取消的搜索");
  });
  it("客户搜索失败时提示错误", async () => {
    vi.mocked(customersApi.options).mockRejectedValueOnce(new Error("客户名单读取失败"));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增需求" }));
    expect(await screen.findByText(/客户名单读取失败/)).toBeVisible();
  });
  it("搜索客户失败时保留需求草稿与列表，并可在弹窗内重试", async () => {
    let failed = false;
    vi.mocked(customersApi.options).mockImplementation(async (keyword) => {
      if (keyword === "张三" && !failed) { failed = true; throw new Error("客户搜索失败"); }
      return customers;
    });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("LD-1")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "新增需求" }));
    const modal = (await screen.findByText("新增客户需求")).closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("需求目标"), "保留的草稿");
    await ui.type(within(modal).getByLabelText("客户"), "张三");
    const failure = await screen.findByText(/客户搜索失败/);
    expect(failure).toBeVisible();
    const popup = failure.closest<HTMLElement>(".ant-select-dropdown")!;
    expect(popup).toBeVisible();
    expect(within(modal).getByLabelText("需求目标")).toHaveValue("保留的草稿");
    expect(screen.getByText("LD-1")).toBeInTheDocument();
    await ui.click(within(popup).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(customersApi.options).toHaveBeenLastCalledWith("张三"));
    await waitFor(() => expect(screen.queryByText(/客户搜索失败/)).not.toBeInTheDocument());
    expect(within(modal).getByLabelText("需求目标")).toHaveValue("保留的草稿");
  });
  it("需求日期筛选失败隐藏旧数据，重试后恢复", async () => {
    const view = renderLight(<CustomerLeadPanel createdPeriod={{ from: "2026-10-01", to: "2026-10-31" }} />, { user: "admin" });
    await screen.findByText("LD-1");
    vi.mocked(leadsApi.page).mockRejectedValueOnce(new Error("需求筛选失败"));
    view.rerender(<CustomerLeadPanel createdPeriod={{ from: "2026-11-01", to: "2026-11-30" }} />);
    expect(await screen.findByText(/需求筛选失败/)).toBeVisible();
    expect(screen.queryByText("LD-1")).toBeNull();
    expect(screen.queryByText("客户需求数据不可用，请点击重新加载")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("LD-1")).toBeInTheDocument();
  });
  it("需求列表翻页时保留统计且不重复请求汇总", async () => {
    vi.mocked(leadsApi.summary).mockResolvedValueOnce({ total_count: 11, open_count: 11 }).mockResolvedValueOnce({ total_count: 11, open_count: 11 });
    vi.mocked(leadsApi.page).mockImplementation(async (params) => pageResponse(
      [{ ...leads[0], lead_no: params?.offset === 10 ? "LD-PAGE2" : "LD-1" }],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-1");
    await waitFor(() => expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("11"));
    let finish!: (value: ReturnType<typeof pageResponse<Lead>>) => void;
    const pending = new Promise<ReturnType<typeof pageResponse<Lead>>>((resolve) => { finish = resolve; });
    vi.mocked(leadsApi.page).mockReturnValueOnce(pending);
    await ui.click(screen.getByTitle("2"));
    expect(screen.getByText("待跟进", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("11");
    expect(leadsApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { finish(pageResponse([{ ...leads[0], lead_no: "LD-PAGE2" }], { total: 11, limit: 10, offset: 10 })); await pending; });
    expect(await screen.findByText("LD-PAGE2")).toBeInTheDocument();
    expect(leadsApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), { signal: expect.any(AbortSignal) });
  });
  it("需求池在后续页切换周期时只请求新周期第一页", async () => {
    vi.mocked(leadsApi.page).mockImplementation(async (params) => pageResponse(
      [{ ...leads[0], lead_no: params?.offset === 10 ? "LD-PAGE2" : "LD-1" }],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    const view = renderLight(<CustomerLeadPanel createdPeriod={{ from: "2026-10-01", to: "2026-10-31" }} />, { user: "admin" });
    await screen.findByText("LD-1");
    await ui.click(screen.getByTitle("2"));
    await screen.findByText("LD-PAGE2");
    vi.mocked(leadsApi.page).mockClear();
    vi.mocked(leadsApi.summary).mockClear();
    view.rerender(<CustomerLeadPanel createdPeriod={{ from: "2026-11-01", to: "2026-11-30" }} />);
    await screen.findByText("LD-1");
    expect(leadsApi.page).toHaveBeenCalledTimes(1);
    expect(leadsApi.page).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, created_from: "2026-11-01" }), { signal: expect.any(AbortSignal) });
    expect(leadsApi.summary).toHaveBeenCalledTimes(1);
  });
  it("需求池首屏按后台分页加载客户、需求和统计", async () => {
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("LD-1")).toBeInTheDocument();
    const row = screen.getByText("LD-1").closest("tr")!;
    expect(within(row).getByText("张三")).toBeInTheDocument();
    expect(customersApi.options).not.toHaveBeenCalled();
    expect(screen.getByText("找号")).toBeInTheDocument();
    expect(screen.getByText("需求总数")).toBeInTheDocument();
    expect(screen.getByText("待跟进", { selector: ".ui-stat__label" })).toBeInTheDocument();
    const shell = document.querySelector(".customer-lead-shell");
    expect(shell).toBeTruthy();
    expect(within(shell as HTMLElement).getByText("客户需求池")).toBeInTheDocument();
    expect(leadsApi.page).toHaveBeenCalledWith({ limit: 10, offset: 0 }, { signal: expect.any(AbortSignal) });
  });

  it("无需求时显示空态文案", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("暂无客户需求")).toBeInTheDocument();
  });

  it("加载失败展示错误横幅", async () => {
    vi.mocked(leadsApi.page).mockRejectedValue(new Error("lead down"));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText(/lead down/)).toBeInTheDocument();
  });

  it("客户列表为空时允许打开新增但要求选择客户", async () => {
    vi.mocked(customersApi.options).mockResolvedValue([]);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("需求总数")).toBeInTheDocument();
    const createButton = screen.getByRole("button", { name: /新增需求/ });
    expect(createButton).toBeEnabled();
    await ui.click(createButton);
    const modal = await screen.findByText("新增客户需求");
    await ui.click(within(modal.closest(".ant-modal-content") as HTMLElement).getByRole("button", { name: /创建需求/ }));
    expect(leadsApi.create).not.toHaveBeenCalled();
  });

  it("重新激活客户需求池时刷新列表", async () => {
    const view = renderLight(<CustomerLeadPanel active={false} />, { user: "admin" });
    expect(leadsApi.page).not.toHaveBeenCalled();

    view.rerender(<CustomerLeadPanel active />);
    expect(await screen.findByText("LD-1")).toBeInTheDocument();
    await waitFor(() => expect(leadsApi.page).toHaveBeenCalledWith({ limit: 10, offset: 0 }, { signal: expect.any(AbortSignal) }));
  });


  it("新增需求接口失败时展示错误", async () => {
    vi.mocked(leadsApi.create).mockRejectedValueOnce(new Error("create boom"));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /新增需求/ }));
    const modal = screen.getByText("新增客户需求").closest(".ant-modal-content") as HTMLElement;
    await ui.click(screen.getByLabelText("客户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByLabelText("需求类型").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("找号", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("预算"), "100");
    await ui.type(screen.getByLabelText("需求目标"), "找一个号");
    await ui.click(within(modal).getByRole("button", { name: /创建需求/ }));
    expect(await within(modal).findByText(/create boom/)).toBeVisible();
    expect(within(modal).getByLabelText("需求目标")).toHaveValue("找一个号");
    await ui.click(within(modal).getByRole("button", { name: /创建需求/ }));
    await waitFor(() => expect(leadsApi.create).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(leadsApi.create).mock.calls;
    expect(calls[0][1]).toBeTruthy();
    expect(calls[1][1]).toBe(calls[0][1]);
    expect(calls[1][0]).toMatchObject({ customer_id: 1, request_type: "FIND_ACCOUNT", budget: "100", target: "找一个号" });
    await waitFor(() => expect(leadsApi.summary).toHaveBeenCalledTimes(2));
  });

  it.each([
    { action: "关闭", title: "关闭客户需求", field: "关闭原因", value: "取消", submit: "确认关闭", method: "close" as const },
    { action: "转单", title: "需求转单", field: "订单编号", value: "HS0001", submit: "确认转单", method: "convert" as const },
  ])("$action 失败在弹窗显示原因并保留输入", async ({ action, title, field, value, submit, method }) => {
    vi.mocked(leadsApi[method]).mockRejectedValueOnce(new Error("操作未完成"));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: action }));
    const modal = screen.getByText(title).closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText(field), value);
    await ui.click(within(modal).getByRole("button", { name: submit }));
    expect(await within(modal).findByText(/操作未完成/)).toBeVisible();
    expect(within(modal).getByLabelText(field)).toHaveValue(value);
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    await ui.click(within(row).getByRole("button", { name: action }));
    const reopened = screen.getByText(title).closest(".ant-modal-content") as HTMLElement;
    expect(within(reopened).queryByText(/操作未完成/)).toBeNull();
    expect(within(reopened).getByLabelText(field)).toHaveValue("");
  });

  it("取消后重开关闭需求仍默认当前操作人", async () => {
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "关闭" }));
    let modal = screen.getByText("关闭客户需求").closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("关闭原因"), "草稿");
    await ui.click(within(modal).getByRole("button", { name: "取消" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    await ui.click(within(row).getByRole("button", { name: "关闭" }));
    modal = screen.getByText("关闭客户需求").closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("关闭原因"), "重新填写");
    await ui.click(within(modal).getByRole("button", { name: "确认关闭" }));
    await waitFor(() => expect(leadsApi.close).toHaveBeenCalledWith(1, { reason: "重新填写", operator_user_ids: [1], expected_revision: "r1" }));
  });

  it("缺客户需求可在转单弹窗补录客户并一步转单", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], customer_id: null, customer_display_name: "" }]));
    vi.mocked(leadsApi.convert).mockResolvedValue({ ...leads[0], status: "CONVERTED" });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "转单" }));
    const modal = (await screen.findByText("需求转单")).closest(".ant-modal-content") as HTMLElement;
    // 缺客户时弹窗提供「补充客户」入口。
    const customerSelect = within(modal).getByLabelText("补充客户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement;
    await ui.click(customerSelect);
    await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" });
    fireEvent.change(within(modal).getByLabelText("补充客户"), { target: { value: "张" } });
    expect(screen.queryByText("C-1 · 张三", { selector: ".ant-select-item-option-content" })).toBeNull();
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("订单编号"), "HS0001");
    await ui.click(within(modal).getByRole("button", { name: /确认转单/ }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenCalledWith(1, { order_no: "HS0001", operator_user_ids: [1], customer_id: 1, expected_revision: "r1" }));
  });

  it("转单补录客户后留空可选订单，刷新时显示待关联订单", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 1, order_type_code: "LEADCONVERT", field_key: "order_id", label: "订单编号", field_type: "TEXT", required: false, is_active: true, sort_order: 10, locked: false, is_custom: false, options: null, note: null },
    ] as never);
    const missing = { ...leads[0], customer_id: null, customer_display_name: "" };
    const pending = { ...leads[0], pending_conversion: true, revision: "r2" };
    vi.mocked(leadsApi.page).mockResolvedValueOnce(pageResponse([missing])).mockResolvedValue(pageResponse([pending]));
    vi.mocked(leadsApi.convert).mockResolvedValue(pending);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "转单" }));
    const modal = within(await screen.findByRole("dialog"));
    await ui.click(modal.getByLabelText("补充客户").closest(".ant-select-selector")!);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.click(modal.getByRole("button", { name: "确认转单" }));
    expect(await screen.findByText("待关联订单")).toBeVisible();
    expect(leadsApi.convert).toHaveBeenCalledWith(1, { customer_id: 1, order_no: "", operator_user_ids: [1], expected_revision: "r1" });
    expect(screen.getByRole("button", { name: "补关联" })).toBeEnabled();
  });

  it("同一订单更换补录客户后清除跨客户确认", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], customer_id: null, customer_display_name: "" }]));
    vi.mocked(customersApi.options).mockResolvedValue([...customers, { id: 2, customer_no: "C-2", display_name: "李四" }]);
    vi.mocked(leadsApi.convert).mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {
      message: "订单未关联此客户", details: { requires_confirmation: true, order_no: "HS0099", lead_id: 1, customer_id: 1 },
    } } });
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "转单" }));
    const modal = within(await screen.findByRole("dialog"));
    const select = modal.getByLabelText("补充客户").closest(".ant-select-selector")!;
    await ui.click(select);
    await ui.click(await screen.findByText("C-1 · 张三", { selector: ".ant-select-item-option-content" }));
    await ui.type(modal.getByLabelText("订单编号"), "HS0099");
    await ui.click(modal.getByRole("button", { name: "确认转单" }));
    await ui.click(await modal.findByRole("checkbox"));
    await ui.click(select);
    await ui.click(await screen.findByText("C-2 · 李四", { selector: ".ant-select-item-option-content" }));
    expect(modal.queryByRole("checkbox")).toBeNull();
    await ui.click(modal.getByRole("button", { name: "确认转单" }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenLastCalledWith(1, { customer_id: 2, order_no: "HS0099", operator_user_ids: [1], expected_revision: "r1" }));
  });

  it("跨客户转单须再次勾选确认，替换订单号时清除确认", async () => {
    const conflict = { isAxiosError: true, response: { status: 409, data: { message: "订单未关联此客户",
      details: { requires_confirmation: true, order_no: "HS0099", lead_id: 1 } } } };
    vi.mocked(leadsApi.convert).mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: /转单/ }));
    const modal = within(screen.getByRole("dialog"));
    const input = modal.getByLabelText("订单编号");
    await ui.type(input, "HS0099");
    await ui.click(modal.getByRole("button", { name: "确认转单" }));
    await ui.click(await modal.findByRole("button", { name: "确认跨客户转单" }));
    expect(leadsApi.convert).toHaveBeenCalledTimes(1);
    await ui.click(modal.getByRole("checkbox"));
    await ui.clear(input);
    expect(modal.queryByRole("checkbox")).toBeNull();
    await ui.type(input, "HS0099");
    await ui.click(modal.getByRole("button", { name: "确认转单" }));
    await ui.click(await modal.findByRole("checkbox"));
    await ui.click(modal.getByRole("button", { name: "确认跨客户转单" }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenLastCalledWith(1, { order_no: "HS0099", operator_user_ids: [1], confirmed_order_no: "HS0099", confirmed_customer_id: 1, expected_revision: "r1" }));
  });

  it("转单时订单编号必填", async () => {
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: /转单/ }));
    const modal = screen.getByText("需求转单").closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByRole("button", { name: /确认转单/ }));

    expect(await screen.findByText("请输入订单编号")).toBeInTheDocument();
    expect(vi.mocked(leadsApi.convert)).not.toHaveBeenCalled();
    await ui.click(within(modal).getByLabelText("订单编号"));
    await ui.click(await screen.findByText("HS0001", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(modal).getByRole("button", { name: /确认转单/ }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenCalledWith(1, { order_no: "HS0001", operator_user_ids: [1], expected_revision: "r1" }));
  });

  it.each([
    { action: "关闭", title: "关闭客户需求", field: "关闭原因", value: "已结束", submit: "确认关闭", method: "close" as const },
    { action: "转单", title: "需求转单", field: "订单编号", value: "HS0001", submit: "确认转单", method: "convert" as const },
  ])("$action 提交期间不能切换目标", async ({ action, title, field, value, submit, method }) => {
    let finish!: (value: Lead) => void;
    vi.mocked(leadsApi[method]).mockReturnValueOnce(new Promise<Lead>((resolve) => { finish = resolve; }));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: action }));
    const modal = screen.getByText(title).closest(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText(field), value);
    await ui.click(within(modal).getByRole("button", { name: submit }));
    await waitFor(() => expect(leadsApi[method]).toHaveBeenCalledTimes(1));
    expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
    expect(within(modal).getByLabelText(field)).toBeDisabled();
    expect(screen.getByText(title)).toBeVisible();
    await act(async () => finish(leads[0]));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith(method === "close" ? "需求已关闭" : "需求已转单"));
  });

  it("转单订单选填时留空保存为待关联", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 1, order_type_code: "LEADCONVERT", field_key: "order_id", label: "关联订单号", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 10, locked: false, is_custom: false, note: null },
    ] as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "转单" }));
    const modal = screen.getByText("需求转单").closest(".ant-modal-content") as HTMLElement;
    await within(modal).findByLabelText("关联订单号");
    await ui.click(within(modal).getByRole("button", { name: "确认转单" }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenCalledWith(1, { order_no: "", operator_user_ids: [1], expected_revision: "r1" }));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("已保存，待关联"));
  });

  it("无原订单查看权限时不允许打开关闭和补关联弹窗", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{
      ...leads[0], pending_conversion: true, pending_order_hidden: true,
    }]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("待核对原订单")).toBeVisible();
    expect(screen.getByRole("button", { name: "无原订单查看权限，无法关闭" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "补关联" })).toBeDisabled();
  });

  it("客户和订单已齐全时显示待确认转单", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{
      ...leads[0], pending_conversion: true, converted_order_id: 7, converted_order_no: "HS0007",
    }]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    expect(await screen.findByText("待确认转单")).toBeVisible();
    expect(screen.queryByText("待关联订单")).not.toBeInTheDocument();
  });

  it("待关联需求已保存订单时，补客户回显原订单供核对", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{
      ...leads[0], customer_id: null, customer_display_name: "", pending_conversion: true,
      converted_order_id: 7, converted_order_no: "HS0007", converted_order_cancelled: true,
    }]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "补关联" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(await modal.findByLabelText("订单编号")).toHaveValue("HS0007");
    expect(modal.getByText(/原关联订单.*已取消/)).toBeVisible();
  });

  it("待关联需求可补填订单，即使该字段已停用", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([{ ...leads[0], pending_conversion: true }]));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 1, order_type_code: "LEADCONVERT", field_key: "order_id", label: "订单编号", field_type: "TEXT", required: false, is_active: false, sort_order: 10, locked: false, is_custom: false },
    ] as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    expect(within(row).getByText("待关联订单")).toBeVisible();
    await ui.click(within(row).getByRole("button", { name: "补关联" }));
    const modal = screen.getByText("需求转单").closest(".ant-modal-content") as HTMLElement;
    await ui.type(await within(modal).findByLabelText("订单编号"), "HS0001");
    await ui.click(within(modal).getByRole("button", { name: "确认转单" }));
    await waitFor(() => expect(leadsApi.convert).toHaveBeenCalledWith(1, { order_no: "HS0001", operator_user_ids: [1], expected_revision: "r1" }));
  });

  it("关闭原因停用后不显示且允许提交", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { id: 1, order_type_code: "LEADCLOSE", field_key: "reason", label: "关闭原因", field_type: "TEXT", options: null, required: false, is_active: false, sort_order: 10, locked: true, is_custom: false, note: null },
    ] as never);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "关闭" }));
    const modal = screen.getByText("关闭客户需求").closest(".ant-modal-content") as HTMLElement;
    await waitFor(() => expect(within(modal).queryByLabelText("关闭原因")).not.toBeInTheDocument());
    await ui.click(within(modal).getByRole("button", { name: "确认关闭" }));
    await waitFor(() => expect(leadsApi.close).toHaveBeenCalledWith(1, { reason: undefined, operator_user_ids: [1], expected_revision: "r1" }));
  });

  it("需求转单订单选项异常时提示并可重试", async () => {
    vi.mocked(leadsApi.orderOptions).mockResolvedValueOnce(null as never).mockResolvedValue(["HS0001"]);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: /转单/ }));
    const modal = screen.getByText("需求转单").closest(".ant-modal-content") as HTMLElement;
    await ui.click(await within(modal).findByText("关联订单加载失败，重新加载"));
    await waitFor(() => expect(leadsApi.orderOptions).toHaveBeenCalledTimes(2));
    expect(within(modal).queryByText("关联订单加载失败，重新加载")).toBeNull();
  });

  it("关闭需求的启用扩展字段计入弹窗分栏", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "LEADCLOSE" ? Array.from({ length: 4 }, (_, index) => ({
      id: 800 + index, order_type_code: scope, field_key: `extra_${index}`, label: `补充${index}`,
      field_type: "TEXT", options: null, required: false, is_active: true, sort_order: index, locked: false, is_custom: true, note: null,
    })) as never : []);
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    const row = (await screen.findByText("LD-1")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "关闭" }));
    const field = await screen.findByLabelText("补充0");
    expect(field.closest(".business-form-layout-2x5")).not.toBeNull();
  });

  it("已关闭需求只提供编辑操作", async () => {
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([
      { id: 2, lead_no: "LD-2", customer_id: 1, customer_display_name: "张三", request_type: "SELL_ACCOUNT", budget: null, target: "卖个号", status: "CLOSED" },
    ]));
    renderLight(<CustomerLeadPanel />, { user: "admin" });
    await screen.findByText("LD-2");
    expect(screen.getByRole("button", { name: "编辑" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /转单/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /关闭/ })).toBeNull();
  });
});

it("需求列表断网恢复只重读失败列表，不重复请求已成功的汇总", async () => {
  vi.mocked(leadsApi.page).mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "ERR_NETWORK" }));
  const { result } = renderHook(() => useCustomerLeadList(true));
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.summary?.total_count).toBe(2);
  await act(async () => {
    window.dispatchEvent(new Event(connectionRestored));
    window.dispatchEvent(new Event(connectionRestored));
  });
  expect(result.current.error).toBeNull();
  expect(result.current.rows).toEqual(leads);
  expect(leadsApi.page).toHaveBeenCalledTimes(2);
  expect(leadsApi.summary).toHaveBeenCalledOnce();
});
