import { beforeEach, vi } from "vitest";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { customerDetail, customerSummary, pageResponse } from "@fixtures/shared/api/api-responses";

export const customerRows = vi.fn<(params?: Parameters<typeof customersApi.page>[0]) => Promise<import("@/shared/api/types/customers").Customer[]>>();

export const customers = [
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

export const counterparties = [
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
