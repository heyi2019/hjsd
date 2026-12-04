import { CustomerEditModal } from "@/customers/profiles/CustomerEditModal";
import { CustomerCreateModal } from "@/customers/profiles/CustomerCreateModal";
import { appMessage } from "@/shared/ui/appFeedback";
import { Form } from "antd";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi, customersApi } from "@/shared/api/customers.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { resolveMockOnce } from "@fixtures/mock-api";
import { customerDetail, customerSummary, pageResponse } from "@fixtures/api-responses";
import { currentReportPeriod } from "@/shared/lib/reportPeriod";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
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
vi.mock("@/customers/leads/CustomerLeadPanel", () => ({ CustomerLeadPanel: () => <div /> }));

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
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOptionSets();
  vi.mocked(customerRows).mockResolvedValue(customers);
  vi.mocked(customersApi.options).mockResolvedValue(customers);
  vi.mocked(customersApi.page).mockImplementation(async (params) => {
    const items = await vi.mocked(customerRows)(params);
    return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
  });
  vi.mocked(customersApi.summary).mockResolvedValue(customerSummary({ month_count: 1, today_count: 1 }));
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
describe("CustomersPage：联系方式直接展示", () => {
  it("客户列配置在桌面排序、手机摘要和更多字段中保持生效", async ({ onTestFinished }) => {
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
    const row = within(await screen.findByRole("row", { name: /张三/ }));
    await user.click(row.getByText("操作", { selector: "summary" }));
    expect(row.getByRole("button", { name: "详情" })).toBeVisible();
    expect(row.getByText("状态")).toBeVisible();
    expect(row.queryByText("CUS-0001")).toBeNull();
    expect(row.queryByText("13800008888")).toBeNull();
    await user.click(row.getByRole("button", { name: "更多字段" }));
    expect(row.getByText("13800008888")).toBeVisible();
    expect(row.getByText("zhangsan").compareDocumentPosition(row.getByText("13800008888"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(row.queryByText("10001")).toBeNull();
    expect(row.queryByText("CUS-0001")).toBeNull();
  });

  it("列表直接展示完整联系方式，不提供额外揭示动作", async () => {
    vi.mocked(customerRows).mockResolvedValue([customers[0]]);
    renderLight(<CustomersPage />, { user: "admin" });

    expect(await screen.findByText("13800008888")).toBeInTheDocument();
    expect(screen.getByText("zhangsan")).toBeInTheDocument();
    expect(screen.getByText("10001")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看/ })).not.toBeInTheDocument();
  });

  it("编辑保存时提交完整联系方式", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(customerRows).mockResolvedValue([customers[0]]);
    vi.mocked(customersApi.patch).mockResolvedValue(customers[0]);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("13800008888");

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
