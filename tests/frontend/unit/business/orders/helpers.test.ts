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
  it("最终取消可分润时显示实际盈亏，仍在库时暂缓", () => {
    const base = { status: "CANCELLED", profit_base: "-95.40", account_status: "VOID" };
    expect(getLedgerProfit(order({ ...base, cancellation_profit_date: "2026-12-02", profit_allocation_allowed: true }))).toBe("-95.40");
    expect(getLedgerProfit(order({ ...base, account_status: "WAITING", profit_allocation_allowed: false }))).toBeNull();
  });

  it("取消单按核算日期显示持平，隐藏未核算或受限金额", () => {
    const cancelled = order({ status: "CANCELLED", account_status: "VOID", profit_base: "0.00",
      cancellation_profit_date: "2026-12-02", profit_allocation_allowed: false });
    expect(getLedgerProfit(cancelled)).toBe("0.00");
    expect(getLedgerProfit({ ...cancelled, order_type: "TH" })).toBe("0.00");
    expect(getLedgerProfit({ ...cancelled, cancellation_profit_date: null })).toBeNull();
    expect(getLedgerProfit({ ...cancelled, profit_base: null })).toBeNull();
  });

  it("分期结束前不显示台账利润，结束后显示实际利润", () => {
    const base = { account_id: 1, account_status: "SOLD", status: "INSTALLMENT", profit_base: "-40.00" };
    for (const installment_status of ["PENDING", "ACTIVE", "OVERDUE", "DEFAULTED", null]) {
      expect(getLedgerProfit(order({ ...base, installment_status }))).toBeNull();
    }
    for (const installment_status of ["SETTLED", "DELIVERED", "CLOSED"]) {
      expect(getLedgerProfit(order({ ...base, installment_status }))).toBe("-40.00");
    }
    expect(getLedgerProfit(order({ ...base, status: "COMPLETED", installment_status: "ACTIVE" }))).toBeNull();
    expect(getLedgerProfit(order({ ...base, status: "COMPLETED", installment_status: "CANCELLED" }))).toBe("-40.00");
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

  it("格式化订单售出金额，不把买入金额混进来", () => {
    expect(formatOrderAmount(order({ sale_amount: "1500.00" }))).toBe("¥1,500.00");
    expect(formatOrderAmount(order({ sale_amount: null }))).toBe("-");
  });

});
