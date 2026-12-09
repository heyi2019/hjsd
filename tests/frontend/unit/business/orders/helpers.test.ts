import { describe, expect, it } from "vitest";
import type { Order } from "@/shared/api/types/orders";
import { formatOrderAmount, getLedgerProfit } from "@/business/orders/helpers";

const order = (overrides: Partial<Order> = {}): Order => ({
  id: 1,
  order_no: "HS-2026-0001",
  order_type: "HS",
  trade_date: "2026-10-01",
  status: "ACTIVE",
  business_mode: "SELF",
  ...overrides,
});

describe("OrdersPage helpers", () => {
  it("格式化订单售出金额，不把买入金额混进来", () => {
    expect(formatOrderAmount(order({ sale_amount: "1500.00" }))).toBe("¥1,500.00");
    expect(formatOrderAmount(order({ sale_amount: null }))).toBe("-");
  });

  it("代挂台账只显示后端已确认核算的利润", () => {
    const dg = (date: string | null, overrides: Partial<Order>) => ({
      ...order({ order_type: "DG", profit_base: "1600.00", ...overrides }),
      consignment_profit_recognition_date: date,
    } as Order);
    expect(getLedgerProfit(dg(null, { status: "COMPLETED", account_id: 1, account_status: "SOLD" }))).toBeNull();
    expect(getLedgerProfit(dg("2026-10-17", { status: "COMPLETED", account_id: 1, account_status: "SOLD" }))).toBe("1600.00");
    expect(getLedgerProfit(dg("2026-12-03", { status: "CANCELLED", account_id: 1, account_status: "VOID", system_offsale_profit_date: "2026-12-03" }))).toBe("1600.00");
    expect(getLedgerProfit(dg(null, { status: "CANCELLED", account_id: 1, account_status: "SOLD" }))).toBeNull();
    expect(getLedgerProfit(dg("2026-10-17", { status: "COMPLETED", account_id: null, account_status: null }))).toBe("1600.00");
  });

});
