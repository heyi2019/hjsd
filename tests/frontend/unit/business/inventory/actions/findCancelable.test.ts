// @vitest-environment jsdom
import { buildInventoryRefund } from "@/business/shared/cancellation/inventoryRefund";
import { describe, expect, it } from "vitest";
import { findCancelableBuy } from "@/business/inventory/InventoryPanel/actions/findCancelable";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";

const detail = (orders: Array<{ order_id: number; events: unknown[] }>, orderId = orders[0]?.order_id) =>
  ({ orders, account: { source_order_id: orderId } }) as AccountExecutionDetail;

describe("查找可冲销买入", () => {
  it("倒序取最近的买入事件，忽略售出事件", () => {
    const d = detail([{ order_id: 1, events: [
      { is_posted: true, id: 1, event_type: "BUY", cancellable_amount: "100.00", portion: 1 },
      { is_posted: true, id: 2, event_type: "BUY", amount: "250.00", cancellable_amount: "70.00", portion: 1 },
      { is_posted: false, id: 3, event_type: "BUY", cancellable_amount: "0.00", portion: 1 },
      { is_posted: true, id: 4, event_type: "SELL", cancellable_amount: "300.00", portion: 1 },
      { is_posted: true, id: 5, event_type: "CANCEL", offset_event_id: 2, amount: "59.00", cancellable_amount: "0.00" },
    ] }]);
    expect(findCancelableBuy(d)).toEqual({ orderId: 1, eventId: 2, amount: "70.00", portion: 1 });
  });

  it("业务日期倒序时仍选最后登记的可退款买入", () => {
    const d = detail([{ order_id: 1, events: [
      { is_posted: true, id: 20, event_type: "BUY", occurred_on: "2026-01-01", cancellable_amount: "80.00", portion: 1, pool_id: 3 },
      { is_posted: true, id: 10, event_type: "BUY", occurred_on: "2026-10-01", cancellable_amount: "100.00", portion: 1, pool_id: 4 },
    ] }]);
    expect(findCancelableBuy(d)).toEqual({ orderId: 1, eventId: 20, amount: "80.00", portion: 1, poolId: 3 });
  });

  it("跨订单时取最近订单的可冲销买入", () => {
    // 库存行明确关联最近一张订单，详情缺少来源号时不能猜测归属。
    const d = detail([
      { order_id: 1, events: [{ is_posted: true, id: 1, event_type: "BUY", cancellable_amount: "10.00", portion: 1 }] },
      { order_id: 2, events: [{ is_posted: true, id: 2, event_type: "BUY", cancellable_amount: "20.00", portion: 1 }] },
    ]);
    d.account.source_order_id = null;
    expect(findCancelableBuy(d)).toBeNull();
    expect(findCancelableBuy(d, 2)).toEqual({ orderId: 2, eventId: 2, amount: "20.00", portion: 1 });
  });

  it("跨订单时取来源订单的可冲销买入", () => {
    const d = detail([
      { order_id: 1, events: [{ is_posted: true, id: 1, event_type: "BUY", cancellable_amount: "10.00", portion: 1 }] },
      { order_id: 2, events: [{ is_posted: true, id: 2, event_type: "BUY", cancellable_amount: "20.00", portion: 1 }] },
    ], 1);
    expect(findCancelableBuy(d)).toEqual({ orderId: 1, eventId: 1, amount: "10.00", portion: 1 });
  });

  it("来源订单本轮零元时不跳至同账号的其他订单", () => {
    const d = detail([
      { order_id: 3, events: [{ is_posted: true, id: 3, event_type: "BUY", cancellable_amount: "0.00" }] },
      { order_id: 1, events: [{ is_posted: true, id: 1, event_type: "BUY", cancellable_amount: "99.00" }] },
    ]);
    expect(findCancelableBuy(d)).toBeNull();
  });

  it("零元重新入库时不会回退已售订单的买入记录", () => {
    const d = detail([{ order_id: 1, events: [
      { id: 3, event_type: "BUY", cancellable_amount: "0.00", is_posted: true },
      { id: 1, event_type: "BUY", cancellable_amount: "100.00", is_posted: true },
      { id: 2, event_type: "SELL", cancellable_amount: "150.00", is_posted: true },
    ] }]);
    expect(findCancelableBuy(d)).toBeNull();
  });

  it("没有可冲销买入时返回 null", () => {
    const d = detail([{ order_id: 1, events: [
      { is_posted: true, id: 1, event_type: "BUY", cancellable_amount: "0.00", portion: 1 },
      { is_posted: true, id: 2, event_type: "SELL", cancellable_amount: "100.00", portion: 1 },
    ] }]);
    expect(findCancelableBuy(d)).toBeNull();
  });
});

it("取消入库按所选日期提交，零退款不夹带账户、凭证和原交易", () => {
  const form = { amount: "0.00", reason: " 更正 ", pool_id: 2, proof_images: ["proof"] };
  const at = "2026-11-03T14:05";
  const zero = buildInventoryRefund(form, at, 7);
  expect(zero).toStrictEqual({ amount: "0.00", reason: "更正", occurred_on: "2026-11-03", unlisted_at: at });
  expect(buildInventoryRefund({ ...form, amount: "0.01" }, at, 7)).toEqual({
    ...zero, amount: "0.01", pool_id: 2, proof_images: ["proof"], offset_event_id: 7,
  });
});
