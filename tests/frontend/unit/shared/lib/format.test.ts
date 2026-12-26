import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executionActionLabel,
  formatDateTimeMinute,
  money,
  statusColor,
  today,
} from "@/shared/lib/format";
import { ACCOUNT_STATUS_LABEL, INSTALLMENT_STATUS_LABEL, ORDER_STATUS_LABEL } from "@/shared/lib/labels";
import { cancelRefundIntro, cancelRefundSuccess } from "@/business/shared/cancellation/cancellationCopy";

afterEach(() => {
  vi.useRealTimers();
});

describe("money：金额展示（前端不做浮点运算，只格式化）", () => {
  it("金额千分位、负数、大额精度及分位进位", () => {
    for (const [input, expected] of [
      ["1234.5", "1,234.50"], ["1000", "1,000.00"], ["0.1", "0.10"], ["0.2", "0.20"],
      ["-88.9", "-88.90"], [1234.567, "1,234.57"],
      ["9999999999999999.99", "9,999,999,999,999,999.99"],
      ["-999999999999999.99", "-999,999,999,999,999.99"],
      ["9999999999999999.995", "10,000,000,000,000,000.00"],
      ["-0.005", "-0.01"], ["1.004", "1.00"],
    ] as const) {
      expect(money(input), String(input)).toBe(expected);
    }
    expect(money(null)).toBe("-");
    expect(money(undefined)).toBe("-");
    expect(money("")).toBe("-");
    expect(money("abc")).toBe("abc");
    expect(money("N/A")).toBe("N/A");
  });

});

describe("today：本地日期字符串", () => {
  it("YYYY-MM-DD 且月日补零", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 5, 12, 0, 0)); // 本地时间 2026-01-05
    expect(today()).toBe("2026-01-05");
  });
});


describe("formatDateTimeMinute：时间展示统一到分钟", () => {
  it("保留日期和时分，隐藏秒与小数", () => {
    expect(formatDateTimeMinute("2026-11-01T12:34:56.789")).toBe("2026-11-01 12:34");
    expect(formatDateTimeMinute(null)).toBe("-");
  });

});

describe("状态枚举标签：与后端枚举一一对应", () => {
  it("订单状态覆盖后端 OrderStatus", () => {
    expect(Object.keys(ORDER_STATUS_LABEL).sort()).toEqual(
      ["ACTIVE", "CANCELLED", "COMPLETED", "INSTALLMENT"].sort(),
    );
  });

  it("分期状态只展示对外业务状态", () => {
    expect(Object.keys(INSTALLMENT_STATUS_LABEL).sort()).toEqual(
      ["ACTIVE", "CANCELLED", "CLOSED", "DEFAULTED", "DELIVERED", "OVERDUE", "RECOVERY_PENDING", "SETTLED"].sort(),
    );
    expect(INSTALLMENT_STATUS_LABEL.ACTIVE).toBe("还款中");
    expect(INSTALLMENT_STATUS_LABEL.RECOVERY_PENDING).toBe("待确认结清");
    expect(INSTALLMENT_STATUS_LABEL.PENDING).toBeUndefined();
  });

  it("账号状态覆盖后端 AccountStatus", () => {
    expect(Object.keys(ACCOUNT_STATUS_LABEL).sort()).toEqual(
      ["WAITING", "SOLD", "VOID"].sort(),
    );
    expect(ACCOUNT_STATUS_LABEL.WAITING).toBe("在库");
  });

  it("交付动作文案：按交付方向区分买号交付与卖号交付", () => {
    expect(executionActionLabel("DELIVER", "HS")).toBe("卖号交付");
    expect(executionActionLabel("DELIVER", "DG", "BUY")).toBe("买号交付");
    expect(executionActionLabel("BUY", "HS")).toBe("回收入库");
    expect(executionActionLabel("BUY", "TH")).toBe("提号入库");
    expect(executionActionLabel("BUY", "DG")).toBe("代挂入库");
    expect(executionActionLabel("SELL", "DG")).toBe("账号售出");
    expect(executionActionLabel("OPERATE", "DG")).toBe("运营");
    expect(executionActionLabel("REBATE", "HS")).toBe("返点");
  });
});

describe("statusColor：颜色只做辅助", () => {
  it("业务状态配色及未知状态回退", () => {
    for (const [color, states] of Object.entries({
      green: ["ACTIVE", "PAID", "SETTLED", "IN_STOCK", "WAITING"],
      red: ["SOLD", "VOID", "OVERDUE", "DEFAULTED", "DISABLED"],
      blue: ["DRAFT", "PENDING", "PARTIALLY_RETURNED", "PARTIALLY_LOST", "PARTIALLY_SETTLED", "INSTALLMENT"],
      cyan: ["COMPLETED", "DELIVERED", "RETURNED"],
      default: ["SOMETHING_NEW"],
    })) {
      for (const status of states) expect(statusColor(status), status).toBe(color);
    }
  });
});

describe("cancellationCopy：分期取消文案唯一源", () => {
  it("分期取消：提示退款和账号回流", () => {
    expect(cancelRefundSuccess("50.00", "WAITING")).toBe("退款已登记：¥50.00，账号已回到库存");
    expect(cancelRefundSuccess("50.00", null)).toBe("退款已登记：¥50.00");
    expect(cancelRefundSuccess("0.00", null)).toBe("分期已取消，本次无退款流水");
    expect(cancelRefundSuccess("0.00", "WAITING")).toBe("分期已取消，本次无退款流水，账号已回到库存");
    expect(cancelRefundIntro()).toBe("填写实际退款金额，有退款时请选择退款账户；有关联账号时，取消后账号回到库存。");
    expect(cancelRefundSuccess("1234.5", "WAITING")).toBe("退款已登记：¥1,234.50，账号已回到库存");
    expect(cancelRefundSuccess(null)).toContain("¥-");
  });

});
