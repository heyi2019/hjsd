import { handleWorkspaceChoice } from "../support/default-workspace";
import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { orderParticipant } from "../support/order-participant";
import { workflow, button } from "../support/modal-workflows";

// WebKit 注册的 Service Worker 会绕过找号请求替身，测试只使用合成结果。
test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page, request }) => handleWorkspaceChoice(page, request));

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

async function finder(page: Page, request: APIRequestContext, info: TestInfo) {
  const { go, btn, dialog, shot, call, tag } = workflow(page, request, info);
  let attempts = 0;
  await page.route("**/api/ai-finder/search", route => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, json: { message: "找号服务暂不可用" } });
    return route.fulfill({ json: {
      filters: { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["皮肤多"], exclude_keywords: [] },
      items: [{ id: 1, title: "合成找号结果", price: "1200.00", sub_title: "安卓 QQ", image: null, source_url: "https://example.invalid/1",
        match_score: 100, matched_conditions: ["预算"], missed_conditions: [] }],
      scanned: 1, matched: 1, ai_parsed: true, notice: null,
    } });
  });
  await go("workbench");
  await btn("AI 找号");
  await expect(button(dialog, "开始找号")).toBeDisabled();
  await btn("王者荣耀 安卓QQ 3000以内 皮肤多", dialog);
  await btn("开始找号", dialog);
  await expect(dialog.getByRole("alert").first()).toBeVisible();
  await shot("找号失败");
  await btn("开始找号", dialog);
  await expect(dialog).toContainText("合成找号结果");
  await shot("AI找号");
  expect(attempts).toBe(2);
  if (page.viewportSize()!.width <= 640) {
    await btn(/加入训练$/, dialog);
    const training = dialog.getByRole("region", { name: "专项样本编辑" });
    await checkModalSelects(training, 1);
    await btn(/^取\s*消$/, training);
    const game = (await call("/game-types")).find((row: {name: string}) => row.name === "王者荣耀");
    await call(`/game-types/${game.id}/catalog`, { kind: "hero", name: tag, aliases: [], revision: 0, hero_id: null });
    await btn(/教给知识库$/, dialog);
    await checkModalSelects(dialog.getByRole("region", { name: "教给知识库" }), 2, {
      知识所属游戏: "王者荣耀", 资料类别: "皮肤", 所属英雄: tag,
    });
    await expect(dialog.getByRole("combobox", { name: "所属英雄" })).toBeVisible();
  }
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 库存消息与订单分润详情按接收人回读已读状态", ({ page, request }, info) => messages(page, request, info));
  test("PC AI找号服务失败后保留条件并重新查询", ({ page, request }, info) => finder(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 库存消息与订单分润详情按接收人回读已读状态", ({ page, request }, info) => messages(page, request, info));
  test("H5 AI找号服务失败后保留条件并重新查询", { tag: "@h5-select" }, ({ page, request }, info) => finder(page, request, info));
});
