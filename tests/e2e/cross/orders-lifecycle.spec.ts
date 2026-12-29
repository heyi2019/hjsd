import { searchLedger, waitForLedgerSearch } from "../support/order-ledger";
import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";
import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * orders 包功能流 E2E（真实后端联调）。
 *
 * 对应 C 档「以功能为纲重构测试体系 → 先建 E2E 后降级契约」的第一步：
 * 用真实业务闭环（而非逐字段断言）守护 orders 的核心能力，待本文件稳定后，
 * tests/backend/integration/business/orders/test_orders_contract.py 中的逐字段契约断言
 * 可降级为状态码 + 关键业务字段的冒烟级。
 *
 * 约定与 business-write.spec.ts 一致：直连 /api，X-Dev-User 头模拟用户，
 * 默认 http://127.0.0.1:8123，可由 ERP_E2E_API_BASE 覆盖。
 */
const apiBase = () => process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
const ADMIN = { "X-Dev-User": "admin" };
const TRADE_DATE = "2026-10-17";

async function createStock(request: APIRequestContext) {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-mobile-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const ledger = await request.get(`${base}/orders`, { headers: ADMIN, params: { keyword: order.order_no } });
  const stockNo = (await ledger.json()).items[0].stock_no;
  expect(stockNo).toMatch(/^KU_\d+$/);
  return { stockNo, order };
}

test("手机按库存编号查订单并进入详情，桌面仍可展开同一笔订单", { tag: "@core" }, async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const [{ stockNo, order }] = await Promise.all([createStock(request), page.goto("/#/business/ledger")]);
  const search = await searchLedger(page, stockNo, "button");
  const summary = page.getByLabel("订单列表").getByRole("button", { name: new RegExp(order.order_no) });
  await expect(summary).toBeVisible();
  await summary.click();
  await Promise.all([
    expect(page.getByRole("heading", { name: "订单详情" })).toBeVisible(),
    expect(page.getByText(stockNo, { exact: true }).first()).toBeVisible(),
  ]);
  await page.getByRole("button", { name: "返回订单列表" }).click();
  await expect(search).toHaveValue(stockNo);
  await page.setViewportSize({ width: 1440, height: 900 });
  // 关键词保存在路由里，刷新时就会发起查询。
  const [restored] = await Promise.all([waitForLedgerSearch(page, stockNo), page.reload()]);
  expect(restored.status()).toBe(200);
  await expect(search).toHaveValue(stockNo);
  const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: order.order_no, exact: true }) });
  const expand = row.locator(".ant-table-row-expand-icon");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await row.getByRole("cell", { name: order.order_no, exact: true }).click();
  const detail = page.locator(".orders-ledger .order-detail");
  await expect(detail).toBeVisible();
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  await expand.press("Enter");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(detail).toBeHidden();
  await expect(expand).toBeFocused();
  await expand.press("Space");
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  await expect(detail).toBeVisible();

  await page.setViewportSize({ width: 641, height: 900 });
  await page.goto("/#/business/inventory");
  const inventorySearch = page.getByRole("searchbox", { name: "搜索库存账号" });
  await inventorySearch.fill(stockNo);
  await inventorySearch.press("Enter");
  // 订单台账切走后仍挂载，同一编号也在隐藏的订单展开行里。
  const inventory = page.locator(".inventory-list");
  const stockRow = inventory.getByRole("row").filter({ has: page.getByRole("cell", { name: stockNo, exact: true }) });
  await stockRow.getByRole("button", { name: "展开行" }).click();
  await expect(inventory.locator(".ui-table-expanded-content .order-detail")).toBeVisible();
  await page.setViewportSize({ width: 640, height: 900 });
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  await expect(page.locator(".ui-table-expanded-content")).toHaveCount(0);
});

test("分润比例即时换算并按最新利润保存", { tag: "@core" }, async ({ page, request }) => {
  const base = apiBase();
  const [created, pool_id] = await Promise.all([request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-allocation-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  } }), fundingAccount(request, base), page.goto("/#/business/ledger")]);
  expect(created.status()).toBe(201);
  const order = await created.json();
  for (const [eventType, amount] of [["BUY", "100.00"], ["SELL", "600.00"]]) {
    const response = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
      event_type: eventType, amount, pool_id, occurred_on: TRADE_DATE, operator_user_ids: [1],
    } });
    expect(response.status(), await response.text()).toBe(201);
  }
  const initial = await (await request.get(`${base}/orders/${order.id}/profit-allocations`, { headers: ADMIN })).json();
  expect(initial.order_profit).toBe("500.00");
  const companyRate = Number(initial.company_rate);
  const staffRate = 100 - companyRate;
  const fixed = (value: number) => value.toFixed(2);
  const initialItems = [
    { allocation_type: "BUY", employee_ids: [1], role: "BUYER", allocation_rate: "0" },
    { allocation_type: "SELL", employee_ids: [1], role: "SALES", allocation_rate: "0" },
    { allocation_type: "OPERATION", employee_ids: [1], role: "SERVICE", allocation_rate: fixed(staffRate) },
    { allocation_type: "COMPANY", employee_ids: [], role: "OWNER", allocation_rate: fixed(companyRate) },
  ];
  const seeded = await request.put(`${base}/orders/${order.id}/profit-allocations`, { headers: ADMIN, data: {
    items: initialItems, amounts_changed: false, rates_changed: true, expected_order_profit: "500.00",
  } });
  expect(seeded.status(), await seeded.text()).toBe(200);

  await searchLedger(page, order.order_no, "enter");
  const row = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "分润配置" }).click();
  const dialog = page.getByRole("dialog", { name: `分润 · ${order.order_no}` });
  await dialog.getByRole("button", { name: "编辑", exact: true }).click();
  const rates = dialog.getByLabel("比例");
  const amounts = dialog.getByLabel("金额");
  const buyRate = Math.min(20, staffRate);
  await rates.nth(0).fill(fixed(buyRate));
  await expect(amounts.nth(0)).toHaveValue(fixed(500 * buyRate / 100));
  await rates.nth(2).fill(fixed(staffRate - buyRate));
  const saved = page.waitForResponse((response) => response.url().includes(`/orders/${order.id}/profit-allocations`) && response.request().method() === "PUT");
  await dialog.locator(".ant-modal-footer .ant-btn-primary").click();
  expect((await saved).status()).toBe(200);
  const final = await (await request.get(`${base}/orders/${order.id}/profit-allocations`, { headers: ADMIN })).json();
  expect(Number(final.totals_by_type.BUY.allocation_amount)).toBe(500 * buyRate / 100);
});
