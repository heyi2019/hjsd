import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";
import { chooseLedgerAction } from "../support/order-ledger";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { navItem } from "../support/api-stub";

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

test("工作台分润消息在弹窗打开后才已读", async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-notification-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const pool_id = await fundingAccount(request, base);
  for (const [eventType, amount] of [["BUY", "100.00"], ["SELL", "600.00"]]) {
    const response = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
      event_type: eventType, amount, pool_id, occurred_on: TRADE_DATE, operator_user_ids: [1],
    } });
    expect(response.status(), await response.text()).toBe(201);
  }
  const inbox = async () => (await (await request.get(`${base}/notifications/inbox?category=sale&limit=50`, { headers: ADMIN })).json()).items as Array<{ id: number; entity_id: string; read_at: string | null }>;
  const notification = (await inbox()).find((item) => item.entity_id === order.order_no);
  expect(notification?.read_at).toBeNull();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/orders/${order.id}/profit-allocations`, async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto("/#/workbench");
    await page.getByRole("tab", { name: "售出消息" }).click();
    await page.getByRole("button", { name: new RegExp(order.order_no) }).click();
    await expect(page).toHaveURL(/allocation_order_id=/);
    expect((await inbox()).find((item) => item.id === notification?.id)?.read_at).toBeNull();
  } finally {
    release();
  }
  await expect(page.getByRole("dialog", { name: `分润 · ${order.order_no}` })).toBeVisible();
  await expect.poll(async () => (await inbox()).find((item) => item.id === notification?.id)?.read_at).not.toBeNull();
});

test("手机按库存编号查订单并进入详情，桌面仍可展开同一笔订单", { tag: "@core" }, async ({ page, request }, testInfo) => {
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
  expect(await summary.evaluate((node) => node.getBoundingClientRect().right <= innerWidth && node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await summary.click();
  await expect(page.getByRole("heading", { name: "订单详情" })).toBeVisible();
  await expect(page.getByText(stockNo, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "返回订单列表" }).click();
  await expect(search).toHaveValue(stockNo);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "black"));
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
  await expect(detail).toHaveCSS("background-image", /^radial-gradient/);
  await page.screenshot({ path: testInfo.outputPath("tech-black-order-detail-pc.png"), animations: "disabled" });

  await page.setViewportSize({ width: 720, height: 900 });
  const scroller = page.locator(".orders-ledger").locator(".ant-table-content").first();
  await expect.poll(() => scroller.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  const detailPosition = () => detail.evaluate(node => {
    const scroll = node.closest(".ant-table-content")!;
    const viewport = scroll.getBoundingClientRect();
    const panel = node.getBoundingClientRect();
    const arrow = scroll.querySelector('.ant-table-row-expand-icon[aria-expanded="true"]')!.getBoundingClientRect();
    return {
      detailVisible: panel.left >= viewport.left - 1 && panel.right <= viewport.right + 1,
      arrowVisible: arrow.left >= viewport.left - 1 && arrow.right <= viewport.right + 1,
    };
  });
  await expect.poll(detailPosition).toEqual({ detailVisible: true, arrowVisible: true });
  await scroller.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await expect.poll(() => scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(detailPosition).toEqual({ detailVisible: true, arrowVisible: true });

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

test("订单台账下架弹窗使用后端当前上架记录", async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "DG", ...orderParticipant("DG"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-consignment-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const posted = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    event_type: "OPERATE", operation_type: "CONSIGNMENT", occurred_on: TRADE_DATE,
    operator_user_ids: [1], form_extra: { consignment_platforms: ["千寻"], listed_at: `${TRADE_DATE}T10:00:00` },
  } });
  expect(posted.status(), await posted.text()).toBe(201);
  const detail = await request.get(`${base}/orders/${order.id}/execution-detail`, { headers: ADMIN });
  expect(detail.status()).toBe(200);
  expect((await detail.json()).orders[0].active_consignments.map((item: { platform: string }) => item.platform)).toEqual(["千寻"]);

  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const row = page.locator(".orders-ledger tbody tr").filter({ hasText: order.order_no }).first();
  await expect(row).toBeVisible();
  await chooseLedgerAction(row, "运营");
  await page.getByRole("menuitem", { name: "下架" }).click();
  await expect(page.getByRole("dialog", { name: "下架" }).getByText("千寻")).toBeVisible();
});

const csvCell = (value: string) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

test("库存页面可选择导出可见列或完整明细", async ({ page, request }) => {
  const base = apiBase();
  const gameAccount = `e2e-export-${Date.now()}`;
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: gameAccount, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status()).toBe(201);
  const order = await created.json();
  const scopes = await (await request.get(`${base}/list-columns`, { headers: ADMIN })).json();
  const columns = scopes.find((scope: { code: string }) => scope.code === "INVENTORY").columns as Array<{ key: string; label: string; is_visible: boolean }>;
  const expectedHeader = columns.filter((column) => column.is_visible && column.key !== "actions").map((column) => csvCell(column.label)).join(",");

  await page.goto("/");
  await navItem(page, "业务中心").click();
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await expect(page.getByText(gameAccount, { exact: true })).toBeVisible();
  const readDownload = async (choice: string) => {
    await page.getByRole("button", { name: "导出", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: choice }).click();
    const path = await (await download).path();
    if (!path) throw new Error("导出文件不可读取");
    return readFile(path, "utf8");
  };
  const visible = await readDownload("导出页面可见列");
  expect(visible.replace(/^\ufeff/, "").split(/\r?\n/)[0]).toBe(expectedHeader);
  const full = await readDownload("导出完整明细");
  expect(full).toContain("执行明细");
  expect(full).toContain(order.order_no);
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const workbookDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "导出库存与逐行明细（工作簿）" }).click();
  const workbook = await workbookDownload;
  expect(workbook.suggestedFilename()).toMatch(/\.xlsx$/);
  expect((await readFile((await workbook.path())!)).subarray(0, 2).toString()).toBe("PK");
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

test("订单台账在桌面和手机筛选分润时一次返回列表与统计", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/business/ledger");
  const panel = page.getByRole("tabpanel", { name: "订单台账" });
  const total = panel.locator(".ui-stat").filter({ hasText: "订单总量" }).locator(".ui-stat__value");
  await expect(total).toHaveText(/^\d+$/);
  const requests: URL[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (["/api/orders", "/api/orders/ledger-summary"].includes(url.pathname) && url.searchParams.has("allocation_status")) {
      requests.push(url);
    }
  });
  for (const [status, label] of [["allocated", "已分润"], ["pending", "未分润"]] as const) {
    if (status === "pending") {
      await page.setViewportSize({ width: 390, height: 844 });
      await panel.getByRole("button", { name: /^筛选/ }).click();
    }
    const select = panel.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: "分润状态筛选" }) });
    await select.locator(".ant-select-selector").click();
    const response = page.waitForResponse(res => {
      const url = new URL(res.url());
      return url.pathname === "/api/orders" && url.searchParams.get("allocation_status") === status;
    });
    await page.locator(".ui-select-pop:visible").getByRole("option", { name: label, exact: true }).click();
    const body = await (await response).json();
    expect(body.summary.total_count).toBe(body.total);
    await expect(total).toHaveText(String(body.total));
    const calls = requests.filter(url => url.searchParams.get("allocation_status") === status);
    expect(calls).toHaveLength(1);
    expect(calls[0].searchParams.get("include_summary")).toBe("true");
  }
});

test("经营中心切换我的收益和全员分润，导出遵循时序", async ({ page }) => {
  const mine = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/reports/commission") && url.searchParams.get("mine") === "true";
  });
  await page.goto("/#/operations?tab=my-earnings&period=all");
  expect((await mine).status()).toBe(200);
  const allPeople = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/reports/commission") && url.searchParams.get("all_people") === "true";
  });
  await page.getByText("全员分润", { exact: true }).click();
  expect((await allPeople).status()).toBe(200);
  await page.getByRole("button", { name: "最旧在前" }).click();
  const exported = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/reports/commission/export.csv") && url.searchParams.get("sort_desc") === "false";
  });
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const result = await exported;
  expect(result.status()).toBe(200);
  expect(new URL(result.url()).searchParams.get("all_people")).toBe("true");
  expect((await downloaded).suggestedFilename()).toBe("分润对账-全部时间.csv");
});


test("编辑订单资金明细时金额和长备注完整可见", async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-finance-display-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const posted = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    event_type: "BUY", pool_id: await fundingAccount(request, base), amount: "1234567.89", occurred_on: TRADE_DATE, operator_user_ids: [1],
    note: "这是一条较长的历史导入备注，用于核对原始订单与资金流水信息是否完整显示。",
  } });
  expect(posted.status(), await posted.text()).toBe(201);
  await page.route("**/api/users/options*", async (route) => {
    const response = await route.fetch();
    const users = await response.json();
    await route.fulfill({ response, json: [...users, { id: 99991, username: "test_second", display_name: "第二位操作人员", is_active: true }] });
  });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const row = page.locator(".orders-ledger tbody tr").filter({ hasText: order.order_no }).first();
  await chooseLedgerAction(row, "编辑");
  // BUY 事件的金额/备注落在操作明细区（非资金明细表），label 带动作名后缀。
  const amount = page.getByLabel(/编辑执行金额/).first();
  const note = page.getByLabel(/编辑执行备注/).first();
  await expect(amount).toHaveValue("1234567.89");
  await expect(note).toHaveValue(/较长的历史导入备注/);
  const operator = page.getByRole("combobox", { name: /编辑执行操作人/ }).first();
  const selector = operator.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]");
  await operator.click();
  await page.getByRole("option", { name: "第二位操作人员" }).click();
  // 选择框宽度固定（不随 tag 数撑开），真正的功能承诺是两名操作人都已选中且在框内完整显示。
  const tags = selector.locator(".ant-select-selection-item");
  await expect(tags).toHaveCount(2);
  for (const tag of await tags.all()) {
    const within = await tag.evaluate((el) => {
      const tagBox = el.getBoundingClientRect();
      const box = el.closest(".ant-select-selector")!.getBoundingClientRect();
      return tagBox.bottom <= box.bottom + 1 && tagBox.right <= box.right + 1;
    });
    expect(within, "已选操作人应完整显示在选择框内").toBe(true);
  }
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 375) {
      await page.goto(`/#/business/ledger/${order.id}`);
      const detail = page.getByRole("tabpanel", { name: "订单台账" });
      if (!(await amount.isVisible())) {
        await detail.getByRole("button", { name: "操作", exact: true }).click();
        await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
      }
    }
    const amountFits = await amount.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth + 1);
    expect(amountFits, `${width}px 金额应完整显示`).toBe(true);
    await expect.poll(() => note.evaluate((el: HTMLTextAreaElement) => el.scrollHeight <= el.clientHeight + 1), { message: `${width}px 备注应完整显示` }).toBe(true);
  }
});

test("提号入库直接保存新日期后，库存列表和操作明细都保留新时间", async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "TH", ...orderParticipant("TH"), trade_date: "2026-12-01",
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-entry-time-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const posted = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    event_type: "BUY", pool_id: await fundingAccount(request, base), amount: "11520.00", occurred_on: "2026-12-01", operator_user_ids: [1],
  } });
  expect(posted.status(), await posted.text()).toBe(201);

  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: order.order_no, exact: true }) });
  await chooseLedgerAction(row, "编辑");
  const picker = page.getByLabel("编辑执行时间 提号入库");
  const expected = "2026-12-06 " + (await picker.inputValue()).slice(11);
  await picker.click();
  await page.getByTitle("2026-12-06", { exact: true }).click();
  await page.getByRole("button", { name: "保存修改" }).click();
  await expect(row.getByText(expected, { exact: true })).toBeVisible();

  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(order.order_no);
  await page.getByRole("searchbox", { name: "搜索库存账号" }).press("Enter");
  const stock = page.getByRole("row").filter({ has: page.getByRole("cell", { name: order.order_no, exact: true }) });
  await expect(stock.getByText(expected, { exact: true })).toBeVisible();
  await stock.getByRole("cell", { name: order.order_no, exact: true }).click();
  const inbound = page.getByRole("cell", { name: "提号入库", exact: true }).locator("..");
  await expect(inbound.getByText(expected, { exact: true })).toBeVisible();
});

test("售出动作改时分后订单台账直接显示新时间", async ({ page, request }) => {
  const base = apiBase();
  const created = await request.post(`${base}/orders`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE, account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_type: "王者荣耀", game_account: `sale-clock-${Date.now()}` },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const pool_id = await fundingAccount(request, base);
  for (const [type, amount] of [["BUY", "100"], ["SELL", "150"]]) {
    const posted = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() }, data: {
      event_type: type, amount, pool_id, occurred_on: TRADE_DATE, operator_user_ids: [1],
    } });
    expect(posted.status(), await posted.text()).toBe(201);
  }
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: order.order_no, exact: true }) });
  await chooseLedgerAction(row, "编辑");
  await page.getByLabel("编辑执行时间 全款售出").click();
  await page.getByTitle("2026-10-18", { exact: true }).click();
  await page.locator('[data-type="hour"] [data-value="16"]').click();
  await page.locator('[data-type="minute"] [data-value="31"]').click();
  await page.getByRole("button", { name: "保存修改" }).click();
  const expected = "2026-10-18 16:31";
  await expect(row.getByText(expected, { exact: true })).toHaveCount(2);
  const action = page.getByRole("cell", { name: "全款售出", exact: true }).locator("..");
  await expect(action.getByText(expected, { exact: true })).toBeVisible();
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
      // 两端独立打开订单，避免同一文档内切换宽度和 hash 时沿用上次保存后的刷新状态。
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
