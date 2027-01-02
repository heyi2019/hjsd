import { expectUnallocatedProfit } from "../support/order-profit";
import { installUiMock } from "../support/ui-mock";

import { fillOrderAccount } from "../support/order-account";
import { chooseLedgerAction } from "../support/order-ledger";

import { test, expect, type Page } from "@playwright/test";

test.beforeEach(installUiMock);

async function openOrderImport(page: Page) {
  await page.goto("/#/settings");
  const tab = page.getByRole("tab", { name: "订单导入", exact: true }).and(page.locator('[aria-controls$="-panel-order-import"]'));
  // 等待设置页入场完成，避免点击点在布局切换时落到顶栏。
  await tab.evaluate(async node => {
    const animations = node.closest(".page-enter")?.getAnimations() ?? [];
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
  const loaded = page.waitForResponse(response => new URL(response.url()).pathname === "/api/order-imports/history");
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const response = await loaded;
  expect(response.ok()).toBe(true);
  expect(new URL(response.url()).searchParams.has("limit")).toBe(true);
}

test("订单预览直接编辑账号和回收价后确认入库", { tag: "@core" }, async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const account = `00${Date.now()}`;
  const [poolResponse] = await Promise.all([request.get(`${apiBase}/pools`, { headers }), openOrderImport(page)]);
  expect(poolResponse.ok()).toBeTruthy();
  const pools = await poolResponse.json();
  const chosen = pools.find((pool: { name: string }) => pool.name === "利润荷包");
  const accountSelect = page.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: "主表资金账户" }) });
  await expect(accountSelect).toContainText("投资款荷包");
  await accountSelect.locator(".ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: chosen.name }).click();
  await page.getByLabel("选择订单文件").setInputFiles({
    name: "待补价订单.csv", mimeType: "text/csv",
    buffer: Buffer.from("业务类型,入库时间,入库操作人,游戏账号/产品,回收价\n回收,2026-10-17,admin,待改,\n"),
  });
  await page.getByRole("button", { name: "预检文件" }).click();
  await expect(page.getByText("请填写回收价")).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("游戏账号/产品").fill(account);
  await dialog.getByLabel("回收价").fill("123.45");
  await dialog.getByRole("button", { name: "保存并重新预检" }).click();
  await expect(page.getByRole("row").filter({ hasText: account })).toContainText("回收价 123.45");
  await page.getByRole("button", { name: "确认导入" }).click();
  await expect(page.getByText(/导入完成：新建 1/)).toBeVisible();
  const list = await (await request.get(`${apiBase}/orders`, { headers, params: { keyword: account } })).json();
  expect(list.items).toHaveLength(1);
  expect(Number(list.items[0].cost_amount)).toBe(123.45);
  const flows = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: list.items[0].id } })).json();
  expect(flows.items).toMatchObject([{ pool_id: chosen.id, direction: "OUT" }]);
});

test("提号建单选择已有合作方，回执丢失后重试只扣一次款", { tag: "@core" }, async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const originalPhone = `138${String(suffix).slice(-8)}`;
  const supplier = `核对同行-${suffix}`;
  const buyer = `链路买家-${suffix}`;
  const game = `建单游戏-${suffix}`;
  const gameAccount = `retry-${suffix}`;
  const createdParty = await request.post(`${apiBase}/counterparties`, {
    headers, data: { type: "PEER", display_name: supplier, phone: originalPhone, source: "E2E" },
  });
  expect(createdParty.status()).toBe(201);
  const party = await createdParty.json();
  const createdBuyer = await request.post(`${apiBase}/customers`, { headers, data: { display_name: buyer } });
  expect(createdBuyer.status()).toBe(201);
  const buyerRecord = (await createdBuyer.json()).customer;
  const configured = await request.post(`${apiBase}/game-types`, {
    headers, data: { name: game, channel_regions: [{ label: "测试区" }] },
  });
  expect(configured.status()).toBe(201);

  await page.goto("/");
  await page.getByRole("button", { name: /^提号/ }).click();
  const modal = page.getByRole("dialog");
  await fillOrderAccount(page, modal, game, gameAccount);
  await modal.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await modal.locator("#th_purchase_amount").fill("100");
  await modal.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  await modal.locator("#counterparty_id").click();
  await modal.locator("#counterparty_id").fill(supplier);
  const loadedParty = page.waitForResponse((response) => response.url().endsWith(`/counterparties/${party.id}`) && response.request().method() === "GET");
  await page.getByRole("option").filter({ hasText: party.counterparty_no }).click();
  expect((await loadedParty).status()).toBe(200);
  // 收到响应头时，合作方资料可能尚未写回表单。等待建单校验实际使用的值。
  await expect(modal.locator("#supplier_nickname")).toHaveValue(supplier);

  const keys: Array<string | null> = [];
  // 同时中断核单响应，验证手动重试沿用原草稿。
  await page.route("**/api/orders/confirmation", route => route.abort("timedout"), { times: 1 });
  let order: { id: number; order_no: string } | undefined;
  await page.route((url) => url.pathname === "/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(await route.request().headerValue("idempotency-key"));
    const response = await route.fetch();
    if (!order && response.status() === 201) {
      order = await response.json();
      return route.abort("timedout");
    }
    return route.fulfill({ response });
  });
  const submit = modal.getByRole("button", { name: "创建订单" });
  await submit.click();
  await expect(modal.locator(".ui-error-banner")).toBeVisible();
  expect(order?.id).toBeTruthy();
  await submit.click();
  const link = page.getByRole("link", { name: "查看订单" });
  await expect(link).toHaveAttribute("href", `#/business/ledger?keyword=${order!.order_no}`);
  await link.click();
  await expect(page.getByRole("row").filter({ hasText: order!.order_no }).first()).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
  expect(new Set(keys).size).toBe(1);
  const ledger = await (await request.get(`${apiBase}/orders`, { headers, params: { keyword: gameAccount } })).json();
  expect(ledger.total).toBe(1);
  const detail = await (await request.get(`${apiBase}/orders/${order!.id}`, { headers })).json();
  expect(detail.events.filter((event: { event_type: string }) => event.event_type === "BUY")).toHaveLength(1);
  const flows = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order!.id } })).json();
  expect(flows.items.filter((row: { order_id: number }) => row.order_id === order!.id)).toMatchObject([
    { direction: "OUT", amount: "100.00" },
  ]);

  // 延续同一笔页面建单，检查库存售出、资金明细和订单利润。
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  const stockRow = page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) });
  await expect(stockRow).toBeVisible();
  await stockRow.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出提号账号" });
  const viewport = page.viewportSize()!;
  for (const size of [{ width: 390, height: 844 }, viewport]) {
    await page.setViewportSize(size);
    const proofTitles = sale.locator(".fund-proof-heading strong");
    await expect(proofTitles).toHaveCount(2);
    await expect(proofTitles.filter({ hasText: /^支付凭证$/ })).toBeVisible();
    await expect(proofTitles.filter({ hasText: /^业务凭证$/ })).toBeVisible();
    await expect(sale.locator('input[type="file"]')).toHaveCount(2);
  }
  await sale.getByRole("combobox", { name: /客户/ }).click();
  await sale.getByRole("combobox", { name: /客户/ }).fill(buyer);
  const buyerLoaded = page.waitForResponse((response) => response.url().endsWith(`/customers/${buyerRecord.id}`) && response.request().method() === "GET");
  await page.getByRole("option").filter({ hasText: buyerRecord.customer_no }).click();
  expect((await buyerLoaded).status()).toBe(200);
  await expect(sale.getByRole("status")).toHaveCount(0);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  for (const upload of await sale.locator('input[type="file"]').all()) {
    await upload.setInputFiles({ name: "凭证.png", mimeType: "image/png", buffer: png });
  }
  await sale.getByLabel("售出金额").fill("160");
  await expect(sale.getByLabel("资金账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]")).toContainText("投资款荷包");
  const saleResponse = page.waitForResponse(r => r.url().endsWith(`/orders/${order!.id}/stock-sale`) && r.request().method() === "POST", { timeout: 15000 });
  await sale.getByRole("button", { name: "确认售出" }).click();
  const submitted = await saleResponse;
  expect(submitted.status()).toBe(201);
  expect(submitted.request().postDataJSON()).toMatchObject({
    proof_images: [expect.stringContaining(png.toString("base64"))],
    business_proof_images: [expect.stringContaining(png.toString("base64"))],
  });
  await expect(sale).toBeHidden();
  await expect(stockRow).toHaveCount(0);

  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order!.order_no);
  await search.press("Enter");
  const financeRows = page.getByRole("row").filter({ hasText: order!.order_no });
  await expect(financeRows).toHaveCount(2);
  await expect(financeRows.filter({ hasText: "100.00" })).toBeVisible();
  await expect(financeRows.filter({ hasText: "160.00" })).toBeVisible();

  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  const profitRow = page.getByRole("row").filter({ hasText: order!.order_no });
  await expect(profitRow).toBeVisible();
  await expect(profitRow).toContainText("160.00");
  await expect(profitRow).toContainText("100.00");
  await expect(profitRow).toContainText("60.00");

  // 退款回库后，重新售出仍沿用原订单和历史资金流水。
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order!.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const ledgerRow = page.getByRole("row").filter({ hasText: order!.order_no }).first();
  await chooseLedgerAction(ledgerRow, "取消售出");
  const cancellation = page.getByRole("dialog", { name: `取消 · ${order!.order_no}` });
  await cancellation.getByLabel("取消原因").fill("客户退款回库");
  await cancellation.getByLabel("退款金额").fill("200");
  await cancellation.getByRole("button", { name: "确认取消" }).click();
  await expect(cancellation.getByText("退款金额不能超过 ¥160.00")).toBeVisible();
  expect((await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order!.id } })).json()).items).toHaveLength(2);
  expect((await (await request.get(`${apiBase}/orders/${order!.id}`, { headers })).json()).status).toBe("COMPLETED");
  await cancellation.getByLabel("退款金额").fill("60");
  await cancellation.locator(".fund-proof-upload input[type=file]").setInputFiles({
    name: "售出退款.png", mimeType: "image/png", buffer: png,
  });
  const canceled = page.waitForResponse(r => r.url().endsWith(`/orders/${order!.id}/events`) && r.request().method() === "POST", { timeout: 15000 });
  await cancellation.getByRole("button", { name: "确认取消" }).click();
  const cancelledResponse = await canceled;
  expect(cancelledResponse.status()).toBe(201);
  expect(cancelledResponse.request().postDataJSON().proof_images).toHaveLength(1);
  expect(Number((await cancelledResponse.json()).event.amount)).toBe(60);
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await expect(stockRow).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(profitRow).toHaveCount(0);
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await stockRow.getByRole("button", { name: "售出" }).click();
  const resale = page.getByRole("dialog", { name: "售出提号账号" });
  await resale.getByRole("combobox", { name: /客户/ }).click();
  await resale.getByRole("combobox", { name: /客户/ }).fill(buyer);
  const resaleBuyerLoaded = page.waitForResponse((response) => response.url().endsWith(`/customers/${buyerRecord.id}`) && response.request().method() === "GET");
  await page.getByRole("option").filter({ hasText: buyerRecord.customer_no }).click();
  expect((await resaleBuyerLoaded).status()).toBe(200);
  await expect(resale.getByRole("status")).toHaveCount(0);
  await resale.getByPlaceholder("请输入金额").fill("200");
  const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${order!.id}/stock-sale`) && r.request().method() === "POST", { timeout: 15000 });
  await resale.getByRole("button", { name: "确认售出" }).click();
  expect((await resold).status()).toBe(201);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const resaleSearch = page.getByRole("searchbox", { name: "流水搜索" });
  await resaleSearch.fill(order!.order_no);
  await resaleSearch.press("Enter");
  await expect(financeRows).toHaveCount(4);
  for (const amount of ["100.00", "200.00"]) await expect(financeRows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await expect(financeRows.getByRole("cell", { name: "160.00", exact: true })).toHaveCount(1);
  await expect(financeRows.getByRole("cell", { name: "60.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await expect(profitRow).toBeVisible();
  await expect(profitRow).toContainText("360.00");
  await expect(profitRow.getByRole("cell", { name: "160.00", exact: true })).toBeVisible();
  await expectUnallocatedProfit(profitRow, "200.00");
});
