import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";
import { chooseLedgerAction } from "../support/order-ledger";
import { test, expect } from "@playwright/test";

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

test("手机按库存编号查订单并进入详情，桌面仍可展开同一笔订单", { tag: "@core" }, async ({ page, request }) => {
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
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#/business/ledger");
  const search = page.getByRole("searchbox", { name: "搜索订单" });
  await search.fill(stockNo);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const summary = page.getByLabel("订单列表").getByRole("button", { name: new RegExp(order.order_no) });
  await expect(summary).toBeVisible();
  await summary.click();
  await expect(page.getByRole("heading", { name: "订单详情" })).toBeVisible();
  await expect(page.getByText(stockNo, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "返回订单列表" }).click();
  await expect(search).toHaveValue(stockNo);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await search.fill(stockNo);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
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
  const stockRow = page.locator(".inventory-table .ant-table-row").filter({ hasText: stockNo });
  await stockRow.locator(".ant-table-row-expand-icon").click();
  await expect(page.locator(".inventory-table .ui-table-expanded-content .order-detail")).toBeVisible();
  await page.setViewportSize({ width: 640, height: 900 });
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  await expect(page.locator(".ui-table-expanded-content")).toHaveCount(0);
});

test("分润比例即时换算并按最新利润保存", { tag: "@core" }, async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-allocation-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  } });
  expect(created.status()).toBe(201);
  const order = await created.json();
  const pool_id = await fundingAccount(request, base);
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

  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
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

test("电脑和手机在订单资金明细更正分期、退款和押金", async ({ page, request }) => {
  test.setTimeout(90000);
  const base = apiBase();
  const post = async (path: string, data: Record<string, unknown>) => {
    const response = await request.post(base + path, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const pools = await (await request.get(base + "/pools", { headers: ADMIN })).json();
  const [firstPool, secondPool] = pools.filter((p: { status: string }) => p.status === "ACTIVE");
  const pool_id = firstPool.id;
  const suffix = Date.now();
  const order = await post("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `linked-${suffix}`, game_type: "王者荣耀" },
    initial_buy: { amount: "360", occurred_on: TRADE_DATE, pool_id, note: "分期买入" },
    initial_costs: [{ amount: "15", occurred_on: TRADE_DATE, pool_id, note: "分期中介费" }],
    form_extra: { business_responsible_ids: [1] },
  });
  const party = await post("/counterparties", { display_name: `押金方-${suffix}`, type: "PEER" });
  const deposit = await post("/deposits", { pool_id, paid_on: TRADE_DATE, amount: "60", counterparty_id: party.id,
    source_order_id: order.id, operator_user_ids: [1] });
  await post(`/deposits/${deposit.id}/returns`, { amount: "10", released_on: TRADE_DATE, operator_user_ids: [1] });
  const contract = await post("/installments/stock-sale", { order_id: order.id, principal: "200", down_payment: "0",
    periods: 1, per_period: "200", first_due_on: TRADE_DATE, paid_on: TRADE_DATE });
  await post(`/installments/${contract.id}/payments`, { amount: "80", paid_on: TRADE_DATE, period_no: 1, pool_id, operator_user_ids: [1] });
  const read = async () => (await request.get(`${base}/orders/${order.id}/cashflow-details?scope=all`, { headers: ADMIN })).json();
  async function verifyEdits(amounts: Record<string, string>) {
    const rows: { flow_no: string; category: string; amount: string }[] = await read();
    for (const mobile of [false, true]) {
      // 各端独立加载订单，避免上一端保存后的刷新卸载操作菜单。
      await page.goto("about:blank");
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      if (mobile) {
        await page.goto(`/#/business/ledger/${order.id}`);
        const detail = page.getByRole("region", { name: "订单详情", exact: true });
        await expect(detail).toContainText(order.order_no);
        await expect(detail.getByRole("table", { name: "资金明细表" })).toBeVisible();
        await detail.getByRole("button", { name: "操作", exact: true }).click();
        await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
      } else {
        await page.goto("/#/business/ledger");
        await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
        await page.getByRole("button", { name: "执行订单搜索" }).click();
        await chooseLedgerAction(page.locator(".orders-ledger tbody tr").filter({ hasText: order.order_no }).first(), "编辑");
      }
      for (const [category, value] of Object.entries(amounts)) {
        const row = rows.find(item => item.category === category)!;
        const input = page.getByLabel(`编辑金额 ${row.flow_no}`, { exact: true });
        const account = page.getByRole("combobox", { name: "编辑资金账户 " + row.flow_no, exact: true });
        if (category === "BUY") {
          await expect(account).toBeVisible();
          await expect(account.locator("xpath=ancestor::td[1]")).toContainText((mobile ? secondPool : firstPool).name);
          await account.locator("xpath=ancestor::td[1]").locator(".ant-select-selector").click({ timeout: 8000 });
          await page.locator(".ui-select-pop:visible").getByRole("option", { name: (mobile ? firstPool : secondPool).name, exact: true }).click();
        } else if (category !== "OTHER") {
          await expect(account).toHaveCount(0);
        }
        await expect(input).toHaveValue(mobile ? value : row.amount);
        await input.fill(mobile ? row.amount : value);
        if (amounts.BUY) {
          await page.getByLabel(`编辑收支备注 ${row.flow_no}`, { exact: true }).fill(category + (mobile ? "手机" : "电脑"));
        }
      }
      const saved = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/execution-edit`) && r.request().method() === "PATCH");
      await page.getByRole("button", { name: "保存修改" }).click();
      const result = await saved;
      expect(result.status(), await result.text()).toBe(200);
      const after = await read();
      for (const [category, value] of Object.entries(amounts)) {
        const old = rows.find(item => item.category === category)!;
        if (category === "BUY") {
          const expectedPool = mobile ? firstPool : secondPool;
          expect(after).toContainEqual(expect.objectContaining({ flow_no: old.flow_no, pool_id: expectedPool.id, pool_name: expectedPool.name }));
        }
        if (amounts.BUY) {
          expect(after).toContainEqual(expect.objectContaining({ flow_no: old.flow_no, note: category + (mobile ? "手机" : "电脑") }));
        }
        expect(after).toContainEqual(expect.objectContaining({ flow_no: old.flow_no, amount: mobile ? old.amount : value }));
      }
    }
  }
  await verifyEdits({ BUY: "350.00", OTHER: "18.00", INSTALLMENT_PAYMENT: "85.00" });
  await post(`/installments/${contract.id}/cancel`, { cancelled_on: TRADE_DATE, reason: "取消合约", refund_amount: "45",
    refund_pool_id: pool_id, operator_user_ids: [1] });
  await verifyEdits({ INSTALLMENT_PAYMENT: "90.00", REFUND: "50.00", DEPOSIT_HOLD: "65.00", DEPOSIT_RELEASE: "20.00" });
});
