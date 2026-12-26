import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as session from "@/shared/state/session";
import type { Account } from "@/shared/api/types/accounts";
import { buildOperationPlatformUsage, buildUnlistingOptions, createOperationPlatformOptions, OrderDetailOperationSection, resolveOperationEventContent } from "@/business/shared/order_detail/OrderDetailOperationSection";
import type { OrderDetailMeta } from "@/business/shared/order_detail/OrderDetail.shared";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderCashflowDetails, optionSetList } from "@fixtures/shared/api/api-responses";
import { renderLight } from "@fixtures/shared/render";

const account = {
  id: 1,
  game_account: "acc-1",
  inventory_type: "RECOVERY",
  status: "WAITING",
  created_by: "admin",
  created_at: "2026-10-01T09:30:00",
  account_description: "高段位账号",
  account_images: [],
  has_secondary: false,
  cost_amount: "100.00",
} as unknown as Account;

const emptyMeta: OrderDetailMeta = {
  listedPlatform: "-", listedAt: "-", listedOperator: "-",
  unlistedPlatform: "-", unlistedAt: "-", unlistedOperator: "-",
  descriptionAt: "-", descriptionOperator: "-", imagesAt: "-", imagesOperator: "-",
  accountDescription: "-", orderParties: null, orderExtras: [],
};

afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
  });
  vi.restoreAllMocks();
});

beforeEach(() => {
  // OrderDetail 编辑态会按 scope 异步加载字段配置。测试不关心配置接口本身，
  // 固定为空响应并主动等待一次微任务，避免异步清理状态落在测试 act 之外。
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue(orderCashflowDetails());
  vi.spyOn(orderFormFieldsApi, "list").mockResolvedValue([]);
  vi.spyOn(orderFormFieldsApi, "listSectionLabels").mockResolvedValue({});
  vi.spyOn(optionSetsApi, "list").mockResolvedValue(optionSetList());
  vi.spyOn(gameTypesApi, "list").mockResolvedValue([]);
  vi.spyOn(customersApi, "options").mockResolvedValue([]);
  vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
});

async function settleFieldConfig() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("OrderDetail", () => {
  it("运营编辑各行共用员工选项，员工更新后显示最新姓名", async () => {
    let reads = 0;
    const employees = Array.from({ length: 100 }, (_, index) => ({
      get id() { reads += 1; return index + 1; }, username: `user${index}`, display_name: `员工${index + 1}`, is_active: true,
    }));
    const { rerender } = renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing employees={employees} operatorUsername="none" />);
    await settleFieldConfig();
    reads = 0;
    rerender(<OrderDetailOperationSection meta={emptyMeta} account={account} editing employees={employees} operatorUsername="none" operationDrafts={{}} />);
    expect(reads).toBeLessThanOrEqual(200);
    rerender(<OrderDetailOperationSection meta={emptyMeta} account={account} editing operatorUsername="none"
      employees={[{ id: 101, username: "new", display_name: "最新员工", is_active: true }, { id: 102, username: "inactive", display_name: "停用员工", is_active: false }]} />);
    await userEvent.click(screen.getByRole("combobox", { name: "编辑描述操作人" }));
    expect(await screen.findByText("最新员工", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.getByText("停用员工", { selector: ".ant-select-item-option-content" }).closest(".ant-select-item-option")).toHaveClass("ant-select-item-option-disabled");
  });
  it("平台占用检查排除当前行且线性读取已有上架", () => {
    let reads = 0;
    const listings = Array.from({ length: 200 }, (_, i) => ({ get platform() { reads += 1; return `平台${i}`; }, eventId: i }));
    const taken = buildOperationPlatformUsage(listings, { a: { operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["草稿平台"] } } });
    expect(taken("平台0", 0, "x")).toBe(false);
    expect(taken("平台0", 1, "x")).toBe(true);
    expect(taken("草稿平台", undefined, "a")).toBe(false);
    expect(taken("草稿平台", undefined, "b")).toBe(true);
    for (let i = 0; i < 200; i++) taken(`平台${i}`, i, "x");
    expect(reads).toBeLessThanOrEqual(400);
    const duplicates = buildOperationPlatformUsage([{ platform: "A", eventId: 1 }, { platform: "A", eventId: 2 }], {
      a: { operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["B"] } },
      b: { operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["B"] } },
    });
    expect(duplicates("A", 1, "x")).toBe(true);
    expect(duplicates("B", undefined, "a")).toBe(true);
  });
  it("编辑寄售价时保留大额金额精度", () => {
    const onEventEdit = vi.fn();
    const listing = { id: 7, event_type: "OPERATE", operation_type: "CONSIGNMENT", amount: "0", occurred_at: "2026-10-01T10:00:00", form_extra: { consignment_platforms: ["平台甲"], consignment_price: "9999999999999999.99" } } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="HS" operationEvents={{ consignment: [listing] }} onEventEdit={onEventEdit} />);
    const price = screen.getByRole("textbox", { name: "编辑寄售价格" });
    expect(price).toHaveDisplayValue("9999999999999999.99");
    fireEvent.change(price, { target: { value: "9999999999999999.98" } });
    expect(onEventEdit).toHaveBeenCalledWith(listing, expect.objectContaining({ form_extra: expect.objectContaining({ consignment_price: "9999999999999999.98" }) }));
    onEventEdit.mockClear();
    fireEvent.change(price, { target: { value: "-1" } });
    expect(onEventEdit).not.toHaveBeenCalled();
    fireEvent.change(price, { target: { value: "1.234" } });
    expect(onEventEdit).not.toHaveBeenCalled();
  });
  it("下架候选保留原顺序和同编号首条匹配", () => {
    const first = { eventId: 7, platform: "甲", listedAt: "10:00" };
    const duplicate = { eventId: 7, platform: "甲", listedAt: "11:00" };
    const missing = { eventId: undefined, platform: "乙", listedAt: "12:00" };
    const result = buildUnlistingOptions([first, duplicate, missing]);
    expect(result.choices.map((item) => item.value)).toEqual(['[7,"甲"]', '[7,"甲"]']);
    expect(result.byKey.get('[7,"甲"]')).toBe(first);
    expect(result.byKey.get('[null,"乙"]')).toBe(missing);
  });

  it("运营平台候选复用词典索引并保留已选平台原有排序", () => {
    let reads = 0;
    const options = Array.from({ length: 100 }, (_, index) => ({
      get value() { reads += 1; return `平台${index}`; }, label: `名称${index}`,
    }));
    const build = createOperationPlatformOptions(options);
    const result = build(["新增甲", "新增乙", "新增甲", "__SYSTEM__"], true);
    expect(result.slice(0, 2).map((item) => item.value)).toEqual(["新增乙", "新增甲"]);
    expect(result[result.length - 1]).toEqual({ value: "__SYSTEM__", label: "本系统" });
    for (let i = 0; i < 50; i += 1) build(["新增甲"], false);
    expect(reads).toBeLessThanOrEqual(200);
  });

  it("同平台多次上架时按上架时间和事件编号区分下架目标", async () => {
    const onOperationEdit = vi.fn();
    const makeListing = (id: number, time: string) => ({ id, event_type: "OPERATE", operation_type: "CONSIGNMENT", amount: "0", occurred_at: time, form_extra: { consignment_platforms: ["平台甲"], listed_at: time } }) as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="HS" operationEvents={{ consignment: [makeListing(7, "2026-10-01T10:00:00"), makeListing(8, "2026-10-02T10:00:00")] }} activeListings={[{ id: "1:7:平台甲", orderId: 1, orderNo: "HS0001", eventId: 7, platform: "平台甲", price: null, listedAt: "2026-10-01 10:00" }, { id: "1:8:平台甲", orderId: 1, orderNo: "HS0001", eventId: 8, platform: "平台甲", price: null, listedAt: "2026-10-02 10:00" }]} onOperationEdit={onOperationEdit} />);
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "编辑下架平台" }).closest(".ant-select-selector")!);
    fireEvent.click(await screen.findByText(/平台甲.*2026-10-02.*事件 8/, { selector: ".ant-select-item-option-content" }));
    expect(onOperationEdit).toHaveBeenCalledWith("unlist", expect.objectContaining({ form_extra: expect.objectContaining({ consignment_event_id: 8, consignment_platforms: ["平台甲"], platform_unlist_scope: "PLATFORM" }) }));
  });
  it.each([false, true])("没有事件登记权限时仅可更正已有运营记录和账号资料，手机模式 %s", async (mobile) => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("max-width: 640px"),
    }));
    const useOriginal = session.useSession;
    vi.spyOn(session, "useSession").mockImplementation(() => ({
      ...useOriginal(), can: (permission: string) => ["order.read", "order.update", "order.create"].includes(permission),
    }));
    const profileChange = vi.fn();
    const existing = { id: 8, event_type: "OPERATE", operation_type: "UNLIST", is_posted: true,
      form_extra: { consignment_event_id: 7, consignment_platforms: ["平台甲"] } } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="HS" orderStatus="ACTIVE"
      onProfileChange={profileChange} operationEvents={{ unlist: [existing] }} />);
    await settleFieldConfig();
    expect(screen.queryByRole("button", { name: "+ 添加上架行" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ 添加下架行" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "编辑上架平台" })).toBeNull();
    expect(screen.queryByLabelText("编辑上架平台时间")).toBeNull();
    expect(screen.queryByLabelText("编辑描述时间")).toBeNull();
    expect(screen.queryByLabelText("编辑作图操作人")).toBeNull();
    expect(screen.getByLabelText("编辑下架平台时间")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("编辑运营描述"), { target: { value: "更新账号资料" } });
    expect(profileChange).toHaveBeenCalledWith({ account_description: "更新账号资料" });
  });

  it("已取消代挂仍在库时保留下架指引，禁止新增上架", () => {
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="DG" orderStatus="CANCELLED" />);
    expect(screen.getByText("本系统下架请通过「下架」操作办理")).toBeVisible();
    expect(screen.queryByRole("button", { name: "+ 添加上架行" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "编辑上架平台" })).toBeNull();
  });

  it.each(["SOLD", "VOID"])("账号 %s 不能换上新平台，允许更正已关联下架的历史记录", (status) => {
    const listing = (id: number) => ({
      id, event_type: "OPERATE", operation_type: "CONSIGNMENT", is_posted: true,
      form_extra: { consignment_platforms: ["平台" + id] },
    }) as never;
    const unlist = {
      id: 9, event_type: "OPERATE", operation_type: "UNLIST", is_posted: true,
      form_extra: { operation_type: "UNLIST", consignment_event_id: 8, consignment_platforms: ["平台8"] },
    } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={{ ...account, status }} editing
      operationEvents={{ consignment: [listing(7), listing(8)], unlist: [unlist] }} />);
    expect(screen.getByRole("combobox", { name: "编辑上架平台" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "编辑上架平台 2" })).not.toBeDisabled();
    expect(screen.getByLabelText("编辑上架平台时间 2")).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: "+ 添加上架行" })).toBeNull();
  });

  it("关联上架事件的历史下架记录锁定平台但仍可编辑时间", () => {
    const unlist = { id: 9, event_type: "OPERATE", operation_type: "UNLIST", amount: "0", occurred_at: "2026-10-02T11:00:00", form_extra: { operation_type: "UNLIST", consignment_event_id: 7, consignment_platforms: ["平台甲"], platform_unlist_scope: "PLATFORM" } } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="DG" operationEvents={{ unlist: [unlist] }} />);
    expect(screen.getByRole("combobox", { name: "编辑下架平台" })).toBeDisabled();
    expect(screen.getByLabelText("编辑下架平台时间")).not.toBeDisabled();
  });
  it.each(["HS", "TH", "DG"] as const)("%s 订单详情不能新增本系统下架", async (orderType) => {
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType={orderType} />);
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "编辑下架平台" }).closest(".ant-select-selector")!);
    expect(screen.queryByText("本系统", { selector: ".ant-select-item-option-content" })).toBeNull();
    if (orderType === "DG") expect(screen.getByText(/本系统下架请/)).toBeInTheDocument();
  });
  it("历史本系统下架锁定目标但仍可编辑时间", () => {
    const unlist = { id: 9, event_type: "OPERATE", operation_type: "UNLIST", amount: "0", occurred_at: "2026-10-02T11:00:00", form_extra: { operation_type: "UNLIST", platform_unlist_scope: "SYSTEM" } } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} editing orderType="DG" operationEvents={{ unlist: [unlist] }} />);
    expect(screen.getByRole("combobox", { name: "编辑下架平台" })).toBeDisabled();
    expect(screen.getByLabelText("编辑本系统下架时间")).not.toBeDisabled();
  });
  it("运营记录区分寄售平台下架和本系统下架", async () => {
    const platform = { id: 8, event_type: "OPERATE", operation_type: "UNLIST", amount: "0", occurred_at: "2026-10-02T10:00:00", reason: "平台停售", form_extra: { operation_type: "UNLIST", platform_unlist_scope: "PLATFORM", consignment_platforms: ["平台甲"] } } as never;
    const system = { id: 9, event_type: "OPERATE", operation_type: "UNLIST", amount: "0", occurred_at: "2026-10-03T10:00:00", form_extra: { operation_type: "UNLIST", platform_unlist_scope: "SYSTEM" } } as never;
    renderLight(<OrderDetailOperationSection meta={emptyMeta} account={account} operationEvents={{ unlist: [platform, system] }} />);
    await settleFieldConfig();
    const platformRow = screen.getAllByRole("row").find((row) => row.textContent?.includes("平台甲"));
    const systemRow = screen.getAllByRole("row").find((row) => row.textContent?.includes("本系统"));
    expect(platformRow).toBeDefined();
    expect(systemRow).toBeDefined();
    expect(within(platformRow!).getByText("下架平台")).toBeInTheDocument();
    expect(within(platformRow!).getByText(/平台停售/)).toBeInTheDocument();
    expect(within(systemRow!).getByText("本系统下架")).toBeInTheDocument();
  });
  it("多条运营记录按各自事件展示平台和寄售价", () => {
    expect(resolveOperationEventContent("consignment", "盼之 / 寄售价 ¥88.00", {
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT",
      form_extra: { consignment_platforms: ["千寻"], consignment_price: 66 },
    })).toBe("千寻 / 寄售价 ¥66.00");
    expect(resolveOperationEventContent("unlist", "本系统", {
      event_type: "OPERATE",
      operation_type: "UNLIST",
      form_extra: { consignment_platforms: ["盼之"], platform_unlist_scope: "PLATFORM" },
    })).toBe("盼之");
    expect(resolveOperationEventContent("consignment", "-", {
      event_type: "OPERATE", operation_type: "CONSIGNMENT",
      form_extra: { consignment_platforms: ["千寻"], consignment_price: "9999999999999999.99" },
    })).toBe("千寻 / 寄售价 ¥9,999,999,999,999,999.99");
  });

});
