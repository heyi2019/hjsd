// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findCancelableBuy } from "@/business/inventory/InventoryPanel/helpers";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";

const detail = (orders: unknown[]) => ({ orders }) as unknown as AccountExecutionDetail;

describe("查找可冲销买入", () => {
  it("倒序取最近的买入事件，忽略售出事件", () => {
    const d = detail([{ order_id: "O1", events: [
      { id: 1, event_type: "BUY", cancellable_amount: "100.00", portion: 1 },
      { id: 2, event_type: "BUY", amount: "250.00", cancellable_amount: "70.00", portion: 1 },
      { id: 3, event_type: "BUY", cancellable_amount: "0.00", portion: 1 },
      { id: 4, event_type: "SELL", cancellable_amount: "300.00", portion: 1 },
      { id: 5, event_type: "CANCEL", offset_event_id: 2, amount: "59.00", cancellable_amount: "0.00" },
    ] }]);
    expect(findCancelableBuy(d)).toEqual({ orderId: "O1", eventId: 2, amount: "70.00", portion: 1 });
  });

  it("业务日期倒序时仍选最后登记的可退款买入", () => {
    const d = detail([{ order_id: "O1", events: [
      { id: 20, event_type: "BUY", occurred_on: "2026-01-01", cancellable_amount: "80.00", portion: 1, pool_id: 3 },
      { id: 10, event_type: "BUY", occurred_on: "2026-10-01", cancellable_amount: "100.00", portion: 1, pool_id: 4 },
    ] }]);
    expect(findCancelableBuy(d)).toEqual({ orderId: "O1", eventId: 20, amount: "80.00", portion: 1, poolId: 3 });
  });

  it("跨订单时取最近订单的可冲销买入", () => {
    const d = detail([
      { order_id: "O1", events: [{ id: 1, event_type: "BUY", cancellable_amount: "10.00", portion: 1 }] },
      { order_id: "O2", events: [{ id: 2, event_type: "BUY", cancellable_amount: "20.00", portion: 1 }] },
    ]);
    expect(findCancelableBuy(d)).toEqual({ orderId: "O2", eventId: 2, amount: "20.00", portion: 1 });
  });

  it("没有可冲销买入时返回 null", () => {
    const d = detail([{ order_id: "O1", events: [
      { id: 1, event_type: "BUY", cancellable_amount: "0.00", portion: 1 },
      { id: 2, event_type: "SELL", cancellable_amount: "100.00", portion: 1 },
    ] }]);
    expect(findCancelableBuy(d)).toBeNull();
  });
});
