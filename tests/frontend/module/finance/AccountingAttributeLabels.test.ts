import { describe, expect, it } from "vitest";
import { ACCOUNTING_ATTRIBUTE_LABEL, ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS, CASHFLOW_CATEGORY_LABEL, ACTIVE_CASHFLOW_CATEGORY_OPTIONS } from "@/shared/lib/labels";

describe("资金核算属性展示名称", () => {
  it("2026-11-18 口径改版后与后端枚举一一对应", () => {
    expect(ACCOUNTING_ATTRIBUTE_LABEL).toStrictEqual({
      SELF_DIRECT_COST: "回收成本",
      SELF_REVENUE: "回收收入",
      TH_DIRECT_COST: "提号成本",
      TH_REVENUE: "提号收入",
      DG_REVENUE: "代挂收入",
      REBATE_INCOME: "返点收入",
      OTHER_INCOME: "其他收入",
      OTHER_EXPENSE: "其他支出",
      OPERATING_EXPENSE: "工作室运营支出",
      DEPOSIT: "押金/保证金",
      INTERNAL_TRANSFER: "内部调拨",
      REVERSAL: "冲销",
      REFUND: "退款",
    });
  });

  it("可选核算属性保留退款并移除冲销", () => {
    expect(ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS.map(option => option.value)).toContain("REFUND");
    expect(ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS.map(option => option.value)).not.toContain("REVERSAL");
  });

  it("退款类别使用中文展示，类别筛选不提供已下线的冲销", () => {
    expect(CASHFLOW_CATEGORY_LABEL.REFUND).toBe("退款");
    expect(ACTIVE_CASHFLOW_CATEGORY_OPTIONS.map(option => option.value)).toContain("REFUND");
    expect(ACTIVE_CASHFLOW_CATEGORY_OPTIONS.map(option => option.value)).not.toContain("REVERSAL");
    expect(ACTIVE_CASHFLOW_CATEGORY_OPTIONS.map(option => option.value)).not.toContain("DEPOSIT_CANCEL");
  });
});
