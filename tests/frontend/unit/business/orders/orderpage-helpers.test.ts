import { latestPostedEvent } from "@/business/shared/cancellation/cancellationEvents";
import { installmentCancellation, refundFunds } from "@/business/shared/cancellation/refundRules";
import { describe, expect, it } from "vitest";
import { resolveCancelAmount, resolveCancellationOperators } from "@/business/orders/helpers";
import { indexEmployeeNames } from "@/shared/lib/operatorDisplay";

describe("订单台账冲销 helpers", () => {
  it("按员工编号建立姓名索引，重复编号保留首名并线性读取", () => {
    let reads = 0;
    const employees = Array.from({ length: 200 }, (_, index) => ({
      get id() { reads += 1; return index + 1; }, display_name: `员工${index + 1}`,
    }));
    const result = indexEmployeeNames([...employees, { id: 1, display_name: "后来的同编号" }]);
    expect(result.get(1)).toBe("员工1");
    expect(result.get(200)).toBe("员工200");
    expect(result.get(201)).toBeUndefined();
    expect(reads).toBeLessThanOrEqual(400);
  });
  it("冲销操作人优先使用表单选择，其次匹配当前员工，最后匹配登录会话", async () => {
    const employees = [{ id: 1, username: "alice" }, { id: 2, username: "bob" }];
    const session = async () => ({ id: 2, username: "bob" });
    expect(await resolveCancellationOperators([7], employees, "alice", session)).toEqual([7]);
    expect(await resolveCancellationOperators([], employees, "alice", session)).toEqual([1]);
    expect(await resolveCancellationOperators([], employees, "unknown", session)).toEqual([2]);
    expect(await resolveCancellationOperators([], [employees[0]], "unknown", session)).toEqual([1]);
    expect(await resolveCancellationOperators([], employees, "unknown", async () => { throw new Error("offline"); })).toBeUndefined();
  });
  const remaining = "500.00";

  it("留空时按后端剩余金额全额冲销", () => {
    expect(resolveCancelAmount({ scope: "ORDERCANC", values: {}, remaining })).toEqual({ ok: true, amount: "500.00" });
    expect(resolveCancelAmount({ scope: "INVREFUND", values: { refund_amount: "" }, remaining })).toEqual({ ok: true, amount: "500.00" });
  });

  it("超过剩余金额时拒绝并提示剩余金额", () => {
    expect(resolveCancelAmount({ scope: "ORDERCANC", values: { cancel_amount: "500.01" }, remaining }))
      .toEqual({ ok: false, error: "退款金额不能超过该动作剩余可退金额 ¥500.00" });
    expect(resolveCancelAmount({ scope: "ORDERCANC", values: { cancel_amount: "9999999999999999.99" }, remaining: "9999999999999999.98" }))
      .toEqual({ ok: false, error: "退款金额不能超过该动作剩余可退金额 ¥9999999999999999.98" });
  });

  it("部分冲销和恰好用完剩余额度均提交原金额", () => {
    for (const amount of ["300", "500.00"]) {
      expect(resolveCancelAmount({ scope: "ORDERCANC", values: { cancel_amount: amount }, remaining }))
        .toEqual({ ok: true, amount });
    }
  });

  it("非数字和负数拒绝，零退款允许", () => {
    expect(resolveCancelAmount({ scope: "ORDERCANC", values: { cancel_amount: "0" }, remaining })).toEqual({ ok: true, amount: "0" });
    for (const bad of ["abc", "-1", " "]) {
      const result = resolveCancelAmount({ scope: "ORDERCANC", values: { cancel_amount: bad }, remaining });
      if (bad === " ") expect(result).toEqual({ ok: true, amount: "500.00" });
      else expect(result).toEqual({ ok: false, error: "请输入有效的退款金额" });
    }
  });

  it("不同 scope 读取各自的金额字段", () => {
    expect(resolveCancelAmount({ scope: "INVREFUND", values: { refund_amount: "120", cancel_amount: "999" }, remaining }))
      .toEqual({ ok: true, amount: "120" });
    expect(resolveCancelAmount({ scope: "ORDERCANC", values: { refund_amount: "999", cancel_amount: "120" }, remaining }))
      .toEqual({ ok: true, amount: "120" });
  });

  it("取消只按最新已入账流水判断，不回退到旧的可退余额", () => {
    const events = [
      { id: 101, event_type: "SELL", is_posted: true, cancellable_amount: "10" },
      { id: 103, event_type: "SELL", is_posted: false, cancellable_amount: "20" },
      { id: 102, event_type: "SELL", is_posted: true, cancellable_amount: "0" },
    ];
    expect(latestPostedEvent(events, "SELL")?.id).toBe(102);
    expect(latestPostedEvent(events, "BUY")).toBeUndefined();
  });

  it("退款改为零后不提交残留账户和凭证，正额保留分期版本和凭证", () => {
    const target = { revision: "v2", paid_amount: "20.00" };
    const values = { refund_amount: "0.00", pool_id: 5, refund_pool_id: 7, proof_images: ["image"],
      cancelled_on: "2026-12-01", reason: "退回", operator_user_ids: [3] };
    expect(() => refundFunds("1", {})).toThrow("请选择可用的资金账户");
    expect(refundFunds("0", values)).toEqual({});
    expect(refundFunds("0.01", values)).toEqual({ pool_id: 5, proof_images: ["image"] });
    const zero = installmentCancellation(target, values);
    expect(zero).not.toHaveProperty("refund_pool_id");
    expect(zero).not.toHaveProperty("proof_images");
    expect(installmentCancellation(target, { ...values, refund_amount: "20" })).toMatchObject({
      refund_pool_id: 7, proof_images: ["image"], expected_revision: "v2", operator_user_ids: [3],
    });
    expect(() => installmentCancellation(target, { ...values, refund_amount: "20.01" })).toThrow("不能超过已收款金额");
  });
});
