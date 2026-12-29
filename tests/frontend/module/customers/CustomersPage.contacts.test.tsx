import { counterparties, customerRows, customers } from "@fixtures/customers/customersPageSetup";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { pageResponse } from "@fixtures/shared/api/api-responses";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api", () => ({ leadsApi: { page: async () => pageResponse([]) } }));
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { latestCustomerFollowup: async () => null } }));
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
vi.mock("@/customers/leads/CustomerLeadPanel", () => ({ CustomerLeadPanel: () => <div /> }));


describe("CustomersPage 客户和合作方列表配置", () => {
  it.each([false, true])("累计利润与状态可独立显示和隐藏，手机模式 %s", async (mobile) => {
    const media = window.matchMedia("");
    const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const scopes = [{ code: "CUSTOMER", label: "客户" }, { code: "COUNTERPARTY", label: "合作方" }];
    const configure = (profit: boolean) => {
      const configs = scopes.map(scope => ({ ...scope, columns: [
        { key: "cumulative_profit", label: "累计利润", is_visible: profit, locked: false, sort_order: 0 },
        { key: "status", label: "状态", is_visible: !profit, locked: false, sort_order: 10 },
      ] }));
      vi.mocked(listColumnsApi.all).mockResolvedValue(configs);
      act(() => configs.forEach(config => updateListColumnScope(config)));
    };
    customerRows.mockResolvedValue([{ ...customers[0], cumulative_profit: "123.45" }]);
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([{ ...counterparties[0], cumulative_profit: "456.78" }]));
    configure(true);
    const view = renderLight(<CustomersPage />, { user: "admin" });
    try {
      const ready = { timeout: 15000 };
      await screen.findByText("张三", {}, ready);
      expect(await screen.findByText(/123\.45/, {}, ready)).toBeVisible();
      configure(false);
      await waitFor(() => expect(screen.queryByText(/123\.45/)).toBeNull(), ready);
      await ui.click(screen.getByRole("tab", { name: /合作方/ }));
      await screen.findByText("同行甲", {}, ready);
      expect(screen.queryByText(/456\.78/)).toBeNull();
      configure(true);
      expect(await screen.findByText(/456\.78/, {}, ready)).toBeVisible();
    } finally {
      view.unmount();
      spy.mockRestore();
      vi.mocked(listColumnsApi.all).mockReset();
      scopes.forEach(scope => updateListColumnScope({ ...scope, columns: [] }));
    }
  });
});

describe("CustomersPage：联系方式直接展示", () => {
  it("客户列配置在桌面排序和手机摘要中保持生效，详情显示完整资料", async ({ onTestFinished }) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const scope = { code: "CUSTOMER", label: "客户" };
    const config = { ...scope, columns: [
      { key: "wechat", label: "微信", is_visible: true, locked: false, sort_order: 0 },
      { key: "phone", label: "手机", is_visible: true, locked: false, sort_order: 1 },
      { key: "qq", label: "QQ", is_visible: false, locked: false, sort_order: 2 },
      { key: "customer_no", label: "客户编号", is_visible: false, locked: false, sort_order: 3 },
    ] };
    vi.mocked(listColumnsApi.all).mockResolvedValue([config]);
    updateListColumnScope(config);
    onTestFinished(() => {
      vi.mocked(listColumnsApi.all).mockReset();
      act(() => updateListColumnScope({ ...scope, columns: [] }));
    });
    vi.mocked(customerRows).mockResolvedValue([customers[0]]);
    const desktop = renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("张三");
    expect(screen.getAllByRole("columnheader").slice(0, 2).map((cell) => cell.textContent)).toEqual(["微信", "手机"]);
    expect(screen.getByRole("cell", { name: "13800008888" })).toBeVisible();
    expect(screen.queryByRole("columnheader", { name: "QQ" })).toBeNull();
    desktop.unmount();

    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<CustomersPage />, { user: "admin" });
    const row = within(await screen.findByRole("button", { name: /张三/ }));
    expect(row.queryByText("CUS-0001")).toBeNull();
    expect(row.queryByText("13800008888")).toBeNull();
    await user.click(row.getByText("张三"));
    const detail = (await screen.findByText("客户详情")).closest("section")!;
    expect(await within(detail).findByText("13800008888")).toBeVisible();
    expect(within(detail).getByText("zhangsan")).toBeVisible();
    expect(within(detail).getByText("10001")).toBeVisible();
  });

  it.each([false, true])("无联系方式查看权时不展示客户手机、微信、QQ，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    const spy = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    try {
      const ui = userEvent.setup({ pointerEventsCheck: 0 });
      renderLight(<CustomersPage />, { user: "finance" });
      const name = await screen.findByText("张三");
      expect(screen.queryByText("13800008888")).toBeNull();
      await ui.click(mobile ? name : screen.getByText("CUS-0001"));
      if (mobile) await screen.findByText("客户详情");
      else await screen.findByRole("dialog");
      for (const text of ["13800008888", "zhangsan", "10001", "微信 UID"]) expect(screen.queryByText(text)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("编辑保存时提交完整联系方式", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(customerRows).mockResolvedValue([customers[0]]);
    vi.mocked(customersApi.patch).mockResolvedValue(customers[0]);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("13800008888");
    expect(screen.getByText("zhangsan")).toBeInTheDocument();
    expect(screen.getByText("10001")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看/ })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /详情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));

    const nameInput = await screen.findByLabelText("名字");
    await user.clear(nameInput);
    await user.type(nameInput, "张三改");
    await user.click(screen.getByRole("button", { name: /保存/ }));

    await waitFor(() => expect(customersApi.patch).toHaveBeenCalled());
    const payload = vi.mocked(customersApi.patch).mock.calls[0][1] as Record<string, unknown>;
    expect(payload.display_name).toBe("张三改");
    expect(payload.phone).toBe("13800008888");
    expect(payload.wechat).toBe("zhangsan");
    expect(payload.qq).toBe("10001");
  });
});

// —— 原 CustomersPage.actions.test.tsx ——
// 同一页面、同一份 catalog automock + 同一份 CustomerLeadPanel 替身。
