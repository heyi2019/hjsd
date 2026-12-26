import { installUiMock } from "../support/ui-mock";

import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { orderParticipant } from "../support/order-participant";
import { workflow } from "../support/modal-workflows";

test.beforeEach(installUiMock);

// WebKit 注册的 Service Worker 会绕过找号请求替身，测试只使用合成结果。
test.use({ serviceWorkers: "block" });

async function messages(page: Page, request: APIRequestContext, info: TestInfo) {
  const { mobile, tag, go, call, btn, shot, tab, dialog } = workflow(page, request, info);
  const pool_id = (await call("/pools")).find((r: { is_default: boolean }) => r.is_default).id;
  const trade_date = "2026-10-17";
  const create = async (name: string) => {
    const order = await call("/orders", { order_type: "HS", ...orderParticipant("HS"), trade_date,
      account_snapshot: { game_account: tag + name, game_password: "sample-11", game_type: "王者荣耀", channel_region: "测试区" },
      form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] } });
    await call("/orders/" + order.id + "/events", { event_type: "BUY", amount: "100", pool_id, occurred_on: trade_date, operator_user_ids: [1] });
    return order;
  };
  const inventory = await create("库存");
  const sold = await create("已售");
  const path = "/orders/" + sold.id;
  await call(path + "/events", { event_type: "SELL", amount: "600", pool_id, occurred_on: trade_date, operator_user_ids: [1] });
  const allocation = await call(path + "/profit-allocations");
  expect(allocation.order_profit).toBe("500.00");
  const rate = Number(allocation.company_rate);
  await call(path + "/profit-allocations", { items: [
    { allocation_type: "BUY", employee_ids: [1], role: "BUYER", allocation_rate: "0" },
    { allocation_type: "SELL", employee_ids: [1], role: "SALES", allocation_rate: "0" },
    { allocation_type: "OPERATION", employee_ids: [1], role: "SERVICE", allocation_rate: (100 - rate).toFixed(2) },
    { allocation_type: "COMPANY", employee_ids: [], role: "OWNER", allocation_rate: rate.toFixed(2) },
  ], amounts_changed: false, rates_changed: true, expected_order_profit: "500.00" }, "PUT");
  await call("/notifications/sync-reminders", {});
  for (const [category, label, name, number] of [
    ["inventory", "库存消息", "消息详情", inventory.order_no], ["sale", "售出消息", "分润通知", sold.order_no],
  ]) {
    const inbox = () => call("/notifications/inbox?limit=50&category=" + category);
    const before = (await inbox()).items.find((item: { message: string }) => item.message.includes(number));
    expect(before, number).toBeTruthy();
    expect(before.read_at).toBeFalsy();
    await go("workbench");
    if (mobile) await btn("查看全部消息");
    await tab(label);
    await btn(new RegExp(number));
    await expect(dialog).toContainText(number);
    if (category === "sale") {
      // 分润通知的可分配利润扣除公司份额。
      await expect(dialog).toContainText((5 * (100 - rate)).toFixed(2));
      await expect(dialog).toContainText("600.00");
      await expect(dialog).toContainText("100.00");
    }
    await shot(name);
    await expect.poll(async () => (await inbox()).items.find((item: { id: number }) => item.id === before.id)?.read_at).toBeTruthy();
  }
}

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 库存消息与订单分润详情按接收人回读已读状态", ({ page, request }, info) => messages(page, request, info));
});
