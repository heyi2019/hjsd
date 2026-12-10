import { orderParticipant } from "../support/order-participant";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { navItem } from "../support/api-stub";

test("设置中下载订单模板并预检导入，重复订单可跳过", async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const sequences = await (await request.get(`${apiBase}/sequences`, { headers })).json();
  const number = sequences.find((item: { prefix: string }) => item.prefix === "DG")?.next_number as string;
  expect(number).toMatch(/^DG\d{4}$/);
  const currentUser = await (await request.get(`${apiBase}/auth/me`, { headers })).json();
  expect(currentUser.id).toBeGreaterThan(0);
  expect(currentUser.username).toBeTruthy();

  await page.goto("/#/settings");
  await page.getByRole("tab", { name: "订单导入" }).click();
  await page.getByRole("radio", { name: "带详情导入" }).check();
  await page.getByRole("checkbox", { name: "操作明细" }).click();
  await expect(page.getByRole("checkbox", { name: "操作明细" })).toBeChecked();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载导入模板" }).click();
  expect((await download).suggestedFilename()).toBe("订单导入模板.xlsx");
  await page.getByRole("radio", { name: "台账展示列" }).check();
  await page.getByLabel("选择订单文件").setInputFiles({
    name: "历史订单.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`订单号,入库时间,业务类型,入库操作人,游戏账号/产品,订单备注\n${number},2026-10-17,代挂,${currentUser.username},导入测试账号,导入联调\n`),
  });
  await page.getByRole("button", { name: "预检文件" }).click();
  await expect(page.getByRole("row").filter({ hasText: number })).toContainText("新建");
  await page.getByRole("button", { name: "确认导入" }).click();
  await expect(page.getByText(/导入完成：新建 1，更新 0，跳过 0/)).toBeVisible();
  const list = await (await request.get(`${apiBase}/orders`, { headers, params: { keyword: number } })).json();
  const order = list.items.find((item: { order_no: string }) => item.order_no === number);
  expect(order.account_id).toBeNull();
  const detail = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
  expect(detail.account_snapshot.game_account).toBe("导入测试账号");
  expect(detail.form_extra.business_responsible_ids).toEqual([currentUser.id]);
  expect(detail.note).toBe("导入联调");

  await page.getByRole("button", { name: "预检文件" }).click();
  await expect(page.getByRole("row").filter({ hasText: number })).toContainText("跳过");
  await page.getByRole("button", { name: "确认导入" }).click();
  await expect(page.getByText(/导入完成：新建 0，更新 0，跳过 1/)).toBeVisible();
});

/** 严格业务契约的真实写入联调：不使用旧 account 兼容字段。 */
test("三类业务建单并按业务规则取消", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const created: number[] = [];
  for (const orderType of ["HS", "TH", "DG"]) {
    const response = await request.post(`${apiBase}/orders`, {
      headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      data: { order_type: orderType, trade_date: "2026-10-17",
        ...orderParticipant(orderType as "HS" | "TH" | "DG"),
        account_snapshot: { game_account: `e2e-${orderType}-${Date.now()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
        form_extra: { business_responsible_ids: [1] } },
    });
    expect(response.status(), await response.text()).toBe(201);
    const body = await response.json();
    expect(body.order_type).toBe(orderType);
    expect(body.account_id).toBeTruthy();
    created.push(body.id);
  }
  for (const orderId of created) {
    const cancelled = await request.post(`${apiBase}/orders/${orderId}/cancel`, {
      headers,
      data: { reason: "E2E 测试清理" },
    });
    expect(cancelled.status()).toBe(200);
    expect((await cancelled.json()).status).toBe("CANCELLED");
  }
});

test("未售出回收和提号取消入库按实际退款保留资金明细", async ({ page, request }) => {
  test.setTimeout(90_000);
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const game = `取消入库-${suffix}`;
  const customerSource = `取消入库客户来源-${suffix}`;
  const supplierSource = `取消入库合作方来源-${suffix}`;
  expect((await request.post(`${apiBase}/option-sets/CUSTOMER_SOURCE/items`, { headers, data: { label: customerSource } })).status()).toBe(201);
  expect((await request.post(`${apiBase}/option-sets/SUPPLIER_SOURCE/items`, { headers, data: { label: supplierSource } })).status()).toBe(201);
  expect((await request.post(`${apiBase}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  async function createInventoryOrder(scenario: { type: string; account: string; price: string }, amount: string) {
    await page.goto("/");
    if (scenario.type === "回收") await page.getByText("自营·回收").first().click();
    else await page.getByRole("button", { name: /^提号/ }).click();
    const create = page.getByRole("dialog");
    await create.locator(".ant-select:has(#game_type) .ant-select-selector").click();
    await create.locator("#game_type").fill(game);
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: game }).click();
    await create.getByRole("textbox", { name: /游戏账号/ }).fill(scenario.account);
    await create.getByLabel("账号密码").fill("E2E-pass");
    await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
    if (scenario.type === "回收") {
      await create.getByLabel("有无二次").click();
      await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("无", { exact: true }).click();
      const customer = create.locator("#customer_id");
      await customer.click();
      await customer.fill(`上家-${suffix}`, { timeout: 10000 });
      await page.getByRole("button", { name: `新建客户：上家-${suffix}` }).click();
      await create.getByRole("combobox", { name: "客户来源" }).click();
      await page.getByTitle(customerSource, { exact: true }).click();
    } else {
      const counterparty = create.locator("#counterparty_id");
      await counterparty.click();
      await counterparty.fill(`供货方-${suffix}`, { timeout: 10000 });
      await page.getByRole("button", { name: `新建合作方：供货方-${suffix}` }).click();
      await create.getByRole("combobox", { name: "合作方来源" }).click();
      await page.getByTitle(supplierSource, { exact: true }).click();
    }
    await create.locator(`#${scenario.price}`).fill(amount);
    await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
    await page.locator("#payment_pool_id_list [role=option]").first().click();
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
    await create.getByRole("button", { name: "创建订单" }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    return response.json();
  }
  for (const scenario of [
    { type: "回收", account: `cancel-hs-${suffix}`, price: "recovery_price", refund: "40" },
    { type: "提号", account: `cancel-th-${suffix}`, price: "th_purchase_amount", refund: "0" },
  ]) {
    const order = await createInventoryOrder(scenario, "100");
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(scenario.account);
    const row = page.getByRole("row").filter({ has: page.getByText(scenario.account, { exact: true }) });
    await row.getByRole("button", { name: "取消", exact: true }).click();
    const cancel = page.getByRole("dialog", { name: `取消入库登记 · ${order.order_no}` });
    await cancel.getByLabel("退回金额").fill("101");
    await cancel.getByLabel("取消原因").fill("上家未能完成交易");
    await cancel.getByRole("button", { name: "确认退款" }).click();
    await expect(cancel.getByText("退回金额不能超过 ¥100.00")).toBeVisible();
    const before = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
    expect(before.items).toHaveLength(1);
    const rejected = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
    expect(rejected.status).toBe("ACTIVE");
    expect(rejected.events.filter((event: { event_type: string }) => event.event_type === "CANCEL")).toHaveLength(0);
    await expect(row).toBeVisible();
    await cancel.getByLabel("退回金额").fill(scenario.refund);
    if (scenario.refund !== "0") {
      await cancel.getByLabel("收款账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
      await page.getByTitle("利润荷包", { exact: true }).last().click();
      await cancel.getByRole("button", { name: "确认退款" }).click();
      await expect(cancel.getByText("退款必须使用原交易的资金账户")).toBeVisible();
      expect((await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(1);
      await cancel.getByLabel("收款账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
      await page.getByTitle("投资款荷包", { exact: true }).last().click();
    }
    if (scenario.type === "回收") {
      const stale = await request.get(`${apiBase}/stocks/inventory/ledger`, { headers, params: { keyword: scenario.account, limit: 10, offset: 0, include_images: false } });
      expect(stale.status()).toBe(200);
      const staleBody = await stale.json();
      await page.route("**/api/stocks/inventory/ledger?*", route => route.fulfill({ json: staleBody }), { times: 1 });
    }
    const cancelled = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/inventory-offsale`) && r.request().method() === "POST");
    await cancel.getByRole("button", { name: "确认退款" }).click();
    expect((await cancelled).status()).toBe(200);
    await expect(cancel).toBeHidden();
    await expect(row).toHaveCount(0);
    if (scenario.type === "回收") {
      await expect(page.getByText("库存数据尚未同步，请重新加载")).toBeVisible();
      await page.getByRole("button", { name: "重新加载" }).click();
      await expect(page.getByText("库存数据尚未同步，请重新加载")).toHaveCount(0);
      await expect(row).toHaveCount(0);
    }
    const detail = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
    expect(detail.status).toBe("CANCELLED");
    const after = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
    expect(after.items.map((flow: { direction: string; amount: string }) => [flow.direction, flow.amount]).sort()).toEqual(
      scenario.refund === "0" ? [["OUT", "100.00"]] : [["IN", "40.00"], ["OUT", "100.00"]],
    );
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).click();
    await page.getByRole("button", { name: "全部" }).click();
    const search = page.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(order.order_no);
    await search.press("Enter");
    const rows = page.getByRole("row").filter({ hasText: order.order_no });
    await expect(rows).toHaveCount(scenario.refund === "0" ? 1 : 2);
    await expect(rows.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
    if (scenario.refund !== "0") await expect(rows.getByRole("cell", { name: "40.00", exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "订单利润" }).click();
    await page.getByRole("button", { name: "全部", exact: true }).click();
    await expect(page.getByRole("row").filter({ hasText: order.order_no })).toHaveCount(0);
    const rebought = await createInventoryOrder(scenario, "1");
    expect(rebought.id).not.toBe(order.id);
    expect(rebought.account_id).not.toBe(order.account_id);
    const retained = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
    expect(retained.items).toEqual(after.items);
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(scenario.account);
    await expect(page.getByRole("row").filter({ has: page.getByText(scenario.account, { exact: true }) })).toHaveCount(1);
  }
});

test("资金闭环：停用流水冲销入口、资金账户划转与日对账", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const poolsResponse = await request.get(`${apiBase}/pools`, { headers });
  expect(poolsResponse.ok()).toBe(true);
  const pools = await poolsResponse.json();
  expect(pools.length).toBeGreaterThanOrEqual(2);
  const source = pools[0].id as number;
  const targetPool = await request.post(`${apiBase}/pools`, { headers, data: { name: `资金闭环-${crypto.randomUUID()}` } });
  expect(targetPool.status()).toBe(201);
  const target = (await targetPool.json()).id as number;

  const flow = await request.post(`${apiBase}/cashflows`, {
    headers: { ...headers, "Idempotency-Key": `cashflow-${Date.now()}` },
    data: {
      pool_id: source,
      occurred_on: "2026-10-17",
      direction: "IN",
      category: "E2E_TEST",
      amount: "10.00",
      note: "E2E 独立收款摘要",
    },
  });
  expect(flow.status()).toBe(201);
  const flowBody = await flow.json();
  expect(flowBody.direction).toBe("IN");
  expect(Number(flowBody.amount)).toBe(10);

  const reversal = await request.post(`${apiBase}/cashflows/${flowBody.id}/reverse`, {
    headers,
    data: { reversed_on: "2026-10-17", reason: "E2E 冲销" },
  });
  expect(reversal.status()).toBe(404);

  const transfer = await request.post(`${apiBase}/transfers`, {
    headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
    data: { source_pool_id: source, target_pool_id: target, amount: "1.00", occurred_on: "2026-10-17" },
  });
  expect(transfer.status()).toBe(201);
  expect((await transfer.json()).cashflows).toHaveLength(2);

  const reconciliation = await request.post(`${apiBase}/reconciliations`, {
    headers,
    data: { pool_id: target, reconciled_on: "2026-10-17", statement_balance: "0.00", reason: "E2E 差异说明" },
  });
  expect(reconciliation.status()).toBe(201);
  const reconciliationBody = await reconciliation.json();
  const resolved = await request.post(`${apiBase}/reconciliations/${reconciliationBody.id}/resolve`, {
    headers,
    data: { reason: "E2E 核对完成" },
  });
  expect(resolved.status()).toBe(200);
  expect((await resolved.json()).status).toBe("RESOLVED");
});

test("客户需求池：新建、查询与转单", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const customerResponse = await request.post(`${apiBase}/customers`, {
    headers,
    data: { display_name: "E2E 需求客户", contact_name: "E2E", phone: "13900000000" },
  });
  expect(customerResponse.status()).toBe(201);
  const customer = (await customerResponse.json()).customer;
  const orderResponse = await request.post(`${apiBase}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17", account_snapshot: { game_account: `e2e-${crypto.randomUUID()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" }, form_extra: { business_responsible_ids: [1] } } });
  expect(orderResponse.status()).toBe(201);
  const order = await orderResponse.json();
  const created = await request.post(`${apiBase}/leads`, {
    headers,
    data: { customer_id: customer.id, request_type: "FIND_ACCOUNT", target: "E2E 指定账号", budget: "100.00" },
  });
  expect(created.status()).toBe(201);
  const lead = await created.json();
  const listed = await request.get(`${apiBase}/leads/page?status=OPEN&customer_id=${customer.id}`, { headers });
  expect(listed.ok()).toBe(true);
  expect((await listed.json()).items.some((item: { id: number }) => item.id === lead.id)).toBe(true);
  const convertUrl = `${apiBase}/leads/${lead.id}/convert`;
  const unconfirmed = await request.post(convertUrl, { headers, data: { order_no: order.order_no } });
  expect(unconfirmed.status()).toBe(409);
  const converted = await request.post(convertUrl, { headers, data: { order_no: order.order_no, confirmed_order_no: order.order_no } });
  expect(converted.status()).toBe(200);
  expect((await converted.json()).status).toBe("CONVERTED");
});

test("客户需求页面关闭和转单与后端状态一致", async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const customerName = `E2E 客户需求 ${Date.now()}`;
  const customerResponse = await request.post(`${apiBase}/customers`, { headers, data: { display_name: customerName } });
  expect(customerResponse.status(), await customerResponse.text()).toBe(201);
  const customer = (await customerResponse.json()).customer;
  const orderResponse = await request.post(`${apiBase}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17", account_snapshot: { game_account: `e2e-${crypto.randomUUID()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" }, form_extra: { business_responsible_ids: [1] } } });
  expect(orderResponse.status(), await orderResponse.text()).toBe(201);
  const order = await orderResponse.json();
  const leads = [];
  for (const target of ["关闭需求", "转单需求"]) {
    const response = await request.post(`${apiBase}/leads`, { headers, data: { customer_id: customer.id, request_type: "FIND_ACCOUNT", target } });
    expect(response.status(), await response.text()).toBe(201);
    leads.push(await response.json());
  }
  const convertFields = await (await request.get(`${apiBase}/order-form-fields`, { headers, params: { order_type_code: "LEADCONVERT" } })).json();
  const orderLabel = convertFields.find((field: { field_key: string }) => field.field_key === "order_id")?.label ?? "订单编号";

  await page.goto("/");
  await navItem(page, "客户中心").click();
  await page.getByRole("tab", { name: "客户需求池" }).click();
  const search = page.getByRole("searchbox", { name: "搜索客户需求" });
  await search.fill(customerName);
  await search.press("Enter");
  const closeRow = page.locator("tr").filter({ hasText: leads[0].lead_no });
  await expect(closeRow).toBeVisible();
  await closeRow.getByRole("button", { name: "关闭", exact: true }).click();
  let modal = page.getByRole("dialog", { name: "关闭客户需求" });
  await modal.getByLabel("关闭原因").fill("未提交的草稿");
  await modal.getByRole("button", { name: "取消" }).click();
  await closeRow.getByRole("button", { name: "关闭", exact: true }).click();
  modal = page.getByRole("dialog", { name: "关闭客户需求" });
  await expect(modal.getByLabel("关闭原因")).toHaveValue("");
  await modal.getByLabel("关闭原因").fill("客户已确认结束");
  await modal.getByRole("button", { name: "确认关闭" }).click();
  await expect(modal).toBeHidden();
  const closed = await (await request.get(`${apiBase}/leads/${leads[0].id}`, { headers })).json();
  expect(closed.status).toBe("CLOSED");
  expect(closed.closed_reason).toBe("客户已确认结束");

  const convertRow = page.locator("tr").filter({ hasText: leads[1].lead_no });
  await expect(convertRow).toBeVisible();
  await convertRow.getByRole("button", { name: "转单" }).click();
  const convertModal = page.getByRole("dialog", { name: "需求转单" });
  await convertModal.getByLabel(orderLabel).fill(order.order_no);
  await convertModal.getByRole("button", { name: "确认转单" }).click();
  await convertModal.getByRole("checkbox", { name: new RegExp(order.order_no) }).check();
  await convertModal.getByRole("button", { name: "确认跨客户转单" }).click();
  await expect(convertModal).toBeHidden();
  const converted = await (await request.get(`${apiBase}/leads/${leads[1].id}`, { headers })).json();
  expect(converted.status).toBe("CONVERTED");
  expect(converted.converted_order_id).toBe(order.id);
});

test("系统通知：查询当前用户的未读通知", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const listed = await request.get(`${apiBase}/notifications/inbox?category=latest`, { headers });
  expect(listed.status()).toBe(200);
  const body = await listed.json();
  expect(Array.isArray(body.items)).toBe(true);
  expect(body.next_cursor === null || typeof body.next_cursor === "string").toBe(true);
});

test("治理能力：报表导出与订单附件闭环", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const report = await request.get(`${apiBase}/reports/order-profit/export.csv`, { headers, params: { from: "2026-01-01", to: "2026-12-31" } });
  expect(report.status()).toBe(200);
  expect(report.headers()["content-type"]).toContain("text/csv");
  const orderResponse = await request.post(`${apiBase}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17", account_snapshot: { game_account: `e2e-${crypto.randomUUID()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" }, form_extra: { business_responsible_ids: [1] } } });
  expect(orderResponse.status()).toBe(201);
  const order = await orderResponse.json();
  const attachmentContent = `E2E ATTACH ${order.order_no} ${Date.now()}`;
  const attachment = await request.post(`${apiBase}/attachments`, {
    headers,
    data: { entity_type: "order", entity_id: order.order_no, file_name: "e2e.txt", content_type: "text/plain", content_base64: Buffer.from(attachmentContent).toString("base64") },
  });
  expect(attachment.status()).toBe(201);
  const attachmentBody = await attachment.json();
  const listed = await request.get(`${apiBase}/attachments`, { headers, params: { entity_type: "order", entity_id: order.order_no } });
  expect((await listed.json()).items.some((item: { id: number }) => item.id === attachmentBody.id)).toBe(true);
  const downloaded = await request.get(`${apiBase}/attachments/${attachmentBody.id}/download`, { headers });
  expect(downloaded.status()).toBe(200);
  expect(await downloaded.text()).toBe(attachmentContent);
  const removed = await request.delete(`${apiBase}/attachments/${attachmentBody.id}`, { headers });
  expect(removed.status()).toBe(200);
});

test("主数据治理：业务类型零本金标记可见", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const types = await request.get(`${apiBase}/order-types`, { headers });
  expect(types.ok()).toBe(true);
  const orderTypes = await types.json();
  expect(orderTypes.find((item: { code: string }) => item.code === "HS")?.is_zero_principal).toBe(false);
  expect(orderTypes.find((item: { code: string }) => item.code === "DG")?.is_zero_principal).toBe(true);
});

test("治理权限：viewer 拒绝报表导出，审计可追溯业务操作", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const viewerExport = await request.get(`${apiBase}/reports/order-profit/export.csv`, { headers: { "X-Dev-User": "viewer" } });
  expect(viewerExport.status()).toBe(403);
  const adminHeaders = { "X-Dev-User": "admin" };
  const created = await request.post(`${apiBase}/orders`, { headers: { ...adminHeaders, "Idempotency-Key": crypto.randomUUID() }, data: { order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17", account_snapshot: { game_account: `e2e-${crypto.randomUUID()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" }, form_extra: { business_responsible_ids: [1] } } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const adminAudit = await request.get(`${apiBase}/audit-logs`, { headers: adminHeaders, params: { entity_type: "order", entity_id: order.order_no, action: "ORDER_CREATE" } });
  expect(adminAudit.status()).toBe(200);
  expect((await adminAudit.json()).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity_type: "order", entity_id: order.order_no, action: "ORDER_CREATE" }),
  ]));
});

test("数据范围：非管理员只能看到授权资金账户", async ({ request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const adminHeaders = { "X-Dev-User": "admin" };
  const pools = await request.get(`${apiBase}/pools`, { headers: adminHeaders });
  expect(pools.status()).toBe(200);
  const poolList = await pools.json();
  expect(poolList.length).toBeGreaterThanOrEqual(2);
  const authorized = poolList[0].id as number;

  const username = `e2e_pool_scope_${Date.now()}`;
  const password = "temporary-pool-scope-123";
  const created = await request.post(`${apiBase}/users`, {
    headers: adminHeaders,
    data: { username, display_name: "E2E 资金范围测试", password, role: "OPERATOR", owner_scope: "SELF" },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const login = await request.post(`${apiBase}/auth/login`, { data: { username, password } });
  expect(login.status()).toBe(200);
  const changed = await request.post(`${apiBase}/auth/change-password`, {
    headers: { Authorization: `Bearer ${(await login.json()).access_token}` },
    data: { old_password: password, new_password: "updated-pool-scope-123" },
  });
  expect(changed.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await changed.json()).access_token}` };

  const unscoped = await request.get(`${apiBase}/pools`, { headers });
  expect(unscoped.status()).toBe(200);
  expect(await unscoped.json()).toEqual([]);
  const update = await request.patch(`${apiBase}/users/${id}`, {
    headers: adminHeaders,
    data: { owner_scope: "TEAM", pool_ids: [authorized], team_ids: [] },
  });
  expect(update.status()).toBe(200);
  expect(await update.json()).toMatchObject({ owner_scope: "TEAM", pool_ids: [authorized] });
  const scoped = await request.get(`${apiBase}/pools`, { headers });
  expect(scoped.status()).toBe(200);
  expect((await scoped.json()).map((pool: { id: number }) => pool.id)).toEqual([authorized]);
});


test("建单流程：关闭未保存表单时可继续编辑或确认放弃", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const mainModal = page.locator(".business-registration-modal");
  // 确认框是独立 portal，用其 Modal 类定位；关闭动画期间仍在 DOM，故以可见性判定。
  const confirm = page.locator(".heijin-fast-confirm");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^(凌晨好|上午好|中午好|下午好|晚上好)，.+$/ })).toBeVisible();

  await page.getByText("自营·回收").first().click();
  await expect(mainModal).toBeVisible();
  await expect(page.getByText("新建回收订单")).toBeVisible();

  // 制造脏值：不填值时点关闭是直接关，不会弹确认框。
  // 必须填「真的注册在 Form 上的字段」——弹窗首个 input 可能是下拉框内嵌的
  // search/readonly 输入，填它不会进 form 值，dirty 判定为 false，也就不会弹确认框。
  const accountInput = mainModal
    .locator('.ant-form-item:has(.ant-form-item-label:has-text("游戏账号"))')
    .locator("input")
    .first();
  await accountInput.fill("E2E·放弃确认");
  await expect(accountInput).toHaveValue("E2E·放弃确认");

  // ① 点确认框 X：确认框收起，回到表单继续编辑。
  await mainModal.locator(".ant-modal-close").first().click();
  await expect(confirm).toBeVisible();
  await confirm.locator(".ant-modal-close").click();
  await expect(confirm).toBeHidden();
  await expect(mainModal).toBeVisible();

  // ② 点「继续编辑」：同上，且不触发 onClose。
  await mainModal.locator(".ant-modal-close").first().click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "继续编辑" }).click();
  await expect(confirm).toBeHidden();
  await expect(mainModal).toBeVisible();

  // ③ 点「放弃」：确认框与主弹窗必须同时消失，不得残留可见确认框。
  //    注：antd 会给双字按钮插空格（「放 弃」），故用正则而非精确名。
  await mainModal.locator(".ant-modal-close").first().click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: /放\s*弃/ }).click();
  await expect(confirm).toBeHidden();
  await expect(mainModal).toBeHidden();

  // 收尾：重新打开不得带出上一个确认框。
  await page.getByText("自营·回收").first().click();
  await expect(mainModal).toBeVisible();
  await expect(confirm).toBeHidden();

  expect(errors).toEqual([]);
});

async function verifyPickupRefundAndResale(page: Page, request: APIRequestContext, refundAmount: "60" | "160") {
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
  await modal.locator(".ant-select:has(#game_type) .ant-select-selector").click();
  await modal.locator("#game_type").fill(game);
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: game }).click();
  await modal.getByRole("textbox", { name: /游戏账号/ }).fill(gameAccount);
  await modal.getByLabel("账号密码").fill("E2E-pass");
  await modal.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await modal.locator("#th_purchase_amount").fill("100");
  await modal.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  await modal.locator("#counterparty_id").click();
  await modal.locator("#counterparty_id").fill(supplier);
  const loadedParty = page.waitForResponse((response) => response.url().endsWith(`/counterparties/${party.id}`) && response.request().method() === "GET");
  await page.getByTitle(`${party.counterparty_no} · ${supplier}`, { exact: true }).click();
  expect((await loadedParty).status()).toBe(200);

  const keys: Array<string | null> = [];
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
  await sale.getByRole("combobox", { name: /客户/ }).click();
  await sale.getByRole("combobox", { name: /客户/ }).fill(buyer);
  const buyerLoaded = page.waitForResponse((response) => response.url().endsWith(`/customers/${buyerRecord.id}`) && response.request().method() === "GET");
  await page.getByTitle(`${buyerRecord.customer_no} · ${buyer}`, { exact: true }).click();
  expect((await buyerLoaded).status()).toBe(200);
  await expect(sale.getByRole("status")).toHaveCount(0);
  await sale.getByLabel("售出金额").fill("160");
  await expect(sale.getByLabel("资金账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]")).toContainText("投资款荷包");
  const saleResponse = page.waitForResponse(r => r.url().endsWith(`/orders/${order!.id}/stock-sale`) && r.request().method() === "POST", { timeout: 15000 });
  await sale.getByRole("button", { name: "确认售出" }).click();
  expect((await saleResponse).status()).toBe(201);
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
  await ledgerRow.getByRole("button", { name: "取消", exact: true }).click();
  const cancellation = page.getByRole("dialog", { name: `取消 · ${order!.order_no}` });
  await cancellation.getByLabel("取消原因").fill("客户退款回库");
  await cancellation.getByLabel("退款金额").fill("200");
  await cancellation.getByRole("button", { name: "确认取消" }).click();
  await expect(cancellation.getByText("退款金额不能超过 ¥160.00")).toBeVisible();
  expect((await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order!.id } })).json()).items).toHaveLength(2);
  expect((await (await request.get(`${apiBase}/orders/${order!.id}`, { headers })).json()).status).toBe("COMPLETED");
  await cancellation.getByLabel("退款金额").fill(refundAmount);
  const canceled = page.waitForResponse(r => r.url().endsWith(`/orders/${order!.id}/events`) && r.request().method() === "POST", { timeout: 15000 });
  await cancellation.getByRole("button", { name: "确认取消" }).click();
  const cancelledResponse = await canceled;
  expect(cancelledResponse.status()).toBe(201);
  expect(Number((await cancelledResponse.json()).event.amount)).toBe(Number(refundAmount));
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await expect(stockRow).toBeVisible();
  await page.goto("/#/operations");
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
  await page.getByTitle(`${buyerRecord.customer_no} · ${buyer}`, { exact: true }).click();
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
  await expect(financeRows).toHaveCount(refundAmount === "0" ? 3 : 4);
  for (const amount of ["100.00", "200.00"]) await expect(financeRows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await expect(financeRows.getByRole("cell", { name: "160.00", exact: true })).toHaveCount(refundAmount === "160" ? 2 : 1);
  if (refundAmount === "60") await expect(financeRows.getByRole("cell", { name: "60.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "订单利润" }).click();
  await expect(profitRow).toBeVisible();
  await expect(profitRow).toContainText("360.00");
  await expect(profitRow.getByRole("cell", { name: refundAmount === "0" ? "100.00" : refundAmount === "60" ? "160.00" : "260.00", exact: true })).toBeVisible();
  await expect(profitRow.getByRole("cell", { name: refundAmount === "0" ? "260.00" : refundAmount === "60" ? "200.00" : "100.00", exact: true })).toBeVisible();
  return profitRow;
}

test("提号建单选择已有合作方，回执丢失后重试只扣一次款", async ({ page, request }) => {
  const profit = await verifyPickupRefundAndResale(page, request, "60");
  await expect(profit.getByRole("cell", { name: "200.00", exact: true })).toBeVisible();
});

test("提号全额退款回库后再售按真实流水核算", async ({ page, request }) => {
  const profit = await verifyPickupRefundAndResale(page, request, "160");
  await expect(profit.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
});

test("提号售出后零退款回库并再售", async ({ page, request }) => {
  const profit = await verifyPickupRefundAndResale(page, request, "0");
  await expect(profit.getByRole("cell", { name: "260.00", exact: true })).toBeVisible();
});

test("提号分期售出回执丢失后重试，首付与利润只计一次", async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const suffix = Date.now();
  const game = `分期游戏-${suffix}`;
  const gameAccount = `pickup-installment-${suffix}`;
  const buyer = `分期客户-${suffix}`;
  const supplier = `分期供货方-${suffix}`;
  expect((await request.post(`${apiBase}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  const buyerResponse = await request.post(`${apiBase}/customers`, { headers, data: { display_name: buyer } });
  expect(buyerResponse.status()).toBe(201);
  const buyerRecord = (await buyerResponse.json()).customer;
  const supplierResponse = await request.post(`${apiBase}/counterparties`, { headers, data: { type: "PEER", display_name: supplier, source: "E2E" } });
  expect(supplierResponse.status()).toBe(201);
  const supplierRecord = await supplierResponse.json();
  await page.goto("/");
  await page.getByRole("button", { name: /^提号/ }).click();
  const create = page.getByRole("dialog");
  await create.locator(".ant-select:has(#game_type) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: game }).click();
  await create.getByRole("textbox", { name: /游戏账号/ }).fill(gameAccount);
  await create.getByLabel("账号密码").fill("E2E-pass");
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await create.locator("#th_purchase_amount").fill("100");
  await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  await create.locator("#counterparty_id").click();
  await create.locator("#counterparty_id").fill(supplier);
  const supplierLoaded = page.waitForResponse((response) => response.url().endsWith(`/counterparties/${supplierRecord.id}`) && response.request().method() === "GET");
  await page.getByTitle(`${supplierRecord.counterparty_no} · ${supplier}`, { exact: true }).click();
  expect((await supplierLoaded).status()).toBe(200);
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await create.getByRole("button", { name: "创建订单" }).click();
  const orderResponse = await created;
  expect(orderResponse.status()).toBe(201);
  const order = await orderResponse.json();

  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  const stockRow = page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) });
  await stockRow.getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出提号账号" });
  await sale.getByRole("combobox", { name: /客户/ }).click();
  await sale.getByRole("combobox", { name: /客户/ }).fill(buyer);
  await page.getByTitle(`${buyerRecord.customer_no} · ${buyer}`, { exact: true }).click();
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  await sale.getByLabel("首付金额").fill("250");
  await sale.getByLabel("分期期数").fill("1");
  await sale.getByLabel("每期金额").fill("150");
  await sale.getByRole("button", { name: "确认售出" }).click();
  await expect(sale.getByText("首付不能为负数或超过售出金额")).toBeVisible();
  const rejectedFlows = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(rejectedFlows.items.map((flow: { direction: string; amount: string }) => [flow.direction, flow.amount])).toEqual([["OUT", "100.00"]]);
  const rejectedOrder = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
  expect(rejectedOrder.status).toBe("ACTIVE");
  expect(rejectedOrder.events.filter((event: { event_type: string }) => event.event_type === "SELL")).toHaveLength(0);
  await expect(stockRow).toBeAttached();
  await sale.getByLabel("首付金额").fill("50");
  const keys: Array<string | null> = [];
  let installment: { id: number; inst_no: string } | undefined;
  await page.route(url => url.pathname === "/api/installments/stock-sale", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(await route.request().headerValue("idempotency-key"));
    const response = await route.fetch();
    if (!installment && response.status() === 201) {
      installment = await response.json();
      return route.abort("timedout");
    }
    return route.fulfill({ response });
  });
  await sale.getByRole("button", { name: "确认售出" }).click();
  await expect(sale.locator(".ui-error-banner")).toBeVisible();
  expect(installment?.id).toBeTruthy();
  await sale.getByRole("button", { name: "确认售出" }).click();
  await expect(sale).toBeHidden();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  const initialFlows = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(initialFlows.items).toHaveLength(2);
  expect(initialFlows.items.map((flow: { direction: string; amount: string }) => [flow.direction, flow.amount]).sort()).toEqual([["IN", "50.00"], ["OUT", "100.00"]]);

  await page.goto("/#/business/collections");
  const row = page.getByRole("row").filter({ hasText: installment!.inst_no });
  await row.getByRole("button", { name: "登记收款" }).click();
  const payment = page.getByRole("dialog", { name: `分期收款 · ${installment!.inst_no}` });
  await payment.getByLabel("本次实收").fill("200");
  const rejectedPayment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment!.id}/payments`) && r.request().method() === "POST");
  await payment.getByRole("button", { name: "确认收款" }).click();
  expect((await rejectedPayment).status()).toBe(422);
  await expect(payment.getByText("收款金额超过剩余应收")).toBeVisible();
  const flowsAfterReject = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(flowsAfterReject.items).toHaveLength(2);
  await payment.getByLabel("本次实收").fill("150");
  const paid = page.waitForResponse(r => r.url().endsWith(`/installments/${installment!.id}/payments`) && r.request().method() === "POST");
  await payment.getByRole("button", { name: "确认收款" }).click();
  expect((await paid).status()).toBe(200);
  await expect(payment).toBeHidden();
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const financeRows = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(financeRows).toHaveCount(3);
  for (const amount of ["50.00", "100.00", "150.00"]) await expect(financeRows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "订单利润" }).click();
  const report = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(report).toBeVisible();
  await expect(report).toContainText("200.00");
  await expect(report.getByRole("cell", { name: "100.00", exact: true })).toHaveCount(2);
});

test("重开买入日期早于历史买入时取消库存使用最后登记的流水", async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const writeHeaders = () => ({ ...headers, "Idempotency-Key": crypto.randomUUID() });
  const accountName = `reopen-buy-${Date.now()}`;
  const pools = await (await request.get(`${apiBase}/pools`, { headers })).json();
  const originalPool = pools.find((pool: { name: string }) => pool.name === "投资款荷包");
  const reopenedPool = pools.find((pool: { name: string }) => pool.name === "利润荷包");
  expect(originalPool).toBeTruthy();
  expect(reopenedPool).toBeTruthy();
  const created = await request.post(`${apiBase}/orders`, { headers: writeHeaders(), data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-01-01",
    account_snapshot: { game_account: accountName, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const eventsUrl = `${apiBase}/orders/${order.id}/events`;
  for (const data of [
    { event_type: "BUY", amount: "100", occurred_on: "2026-10-01", pool_id: originalPool.id },
    { event_type: "SELL", amount: "200", occurred_on: "2026-10-02", pool_id: originalPool.id },
  ]) {
    const response = await request.post(eventsUrl, { headers: writeHeaders(), data });
    expect(response.status(), await response.text()).toBe(201);
  }
  const reopened = await request.post(eventsUrl, { headers: writeHeaders(), data: {
    event_type: "BUY", amount: "80", occurred_on: "2026-01-02", pool_id: reopenedPool.id,
  } });
  expect(reopened.status(), await reopened.text()).toBe(201);
  const buy = (await reopened.json()).event;
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(accountName);
  const row = page.getByRole("row").filter({ has: page.getByText(accountName, { exact: true }) });
  await row.getByRole("button", { name: "取消", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `取消入库登记 · ${order.order_no}` });
  await expect(dialog.getByLabel("退回金额")).toHaveValue("80.00", { timeout: 5000 });
  await dialog.locator(".ant-select-selector").first().click({ timeout: 5000 });
  const poolSelect = dialog.getByRole("combobox", { name: /收款账户/ });
  await poolSelect.press("ArrowDown");
  await poolSelect.press("Enter");
  await expect(dialog.getByTitle("利润荷包", { exact: true })).toBeVisible();
  await dialog.getByLabel("取消原因").fill("取消重开入库");
  const cancelled = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/inventory-offsale`) && r.request().method() === "POST", { timeout: 10000 });
  await dialog.getByRole("button", { name: "确认退款" }).click();
  const response = await cancelled;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ amount: "80.00", pool_id: reopenedPool.id, offset_event_id: buy.id });
  const detail = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
  const refunds = detail.events.filter((event: { event_type: string }) => event.event_type === "CANCEL");
  expect(refunds).toHaveLength(1);
  expect(refunds[0]).toMatchObject({ offset_event_id: buy.id, amount: "80.00" });
});

test("订单台账按登记顺序区分重开入库取消和再售退款", async ({ page, request }) => {
  test.setTimeout(90_000);
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const writeHeaders = () => ({ ...headers, "Idempotency-Key": crypto.randomUUID() });
  const pools = await (await request.get(`${apiBase}/pools`, { headers })).json();
  const pool = pools.find((item: { name: string }) => item.name === "投资款荷包");
  expect(pool).toBeTruthy();
  for (const resold of [false, true]) {
    const created = await request.post(`${apiBase}/orders`, { headers: writeHeaders(), data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-01-01",
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `ledger-cancel-${resold}-${Date.now()}`, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    } });
    expect(created.status(), await created.text()).toBe(201);
    const order = await created.json();
    const eventsUrl = `${apiBase}/orders/${order.id}/events`;
    const events = [
      { event_type: "BUY", amount: "100", occurred_on: "2026-10-01", pool_id: pool.id },
      { event_type: "SELL", amount: "200", occurred_on: "2026-10-02", pool_id: pool.id },
      { event_type: "BUY", amount: "80", occurred_on: "2026-01-02", pool_id: pool.id },
      ...(resold ? [{ event_type: "SELL", amount: "300", occurred_on: "2026-01-03", pool_id: pool.id }] : []),
    ];
    let latest: { id: number } = { id: 0 };
    for (const data of events) {
      const response = await request.post(eventsUrl, { headers: writeHeaders(), data });
      expect(response.status(), await response.text()).toBe(201);
      latest = (await response.json()).event;
    }
    await page.goto("/#/business/ledger");
    await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
    await page.getByRole("button", { name: "执行订单搜索" }).click();
    await page.getByRole("row").filter({ hasText: order.order_no }).first().getByRole("button", { name: "取消", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `取消 · ${order.order_no}` });
    const amountLabel = resold ? "退款金额" : "退回金额";
    const expectedAmount = resold ? "300.00" : "80.00";
    await expect(dialog.getByLabel(amountLabel)).toHaveValue(expectedAmount);
    await dialog.getByLabel("取消原因").fill(resold ? "客户退款" : "取消重开入库");
    const expectedPath = resold ? `/orders/${order.id}/events` : `/orders/${order.id}/inventory-offsale`;
    const written = page.waitForResponse(r => r.url().endsWith(expectedPath) && r.request().method() === "POST", { timeout: 10000 });
    await dialog.getByRole("button", { name: "确认取消" }).click();
    const response = await written;
    expect(response.status(), await response.text()).toBe(resold ? 201 : 200);
    expect(response.request().postDataJSON()).toMatchObject({ amount: expectedAmount, pool_id: pool.id, offset_event_id: latest.id });
    const detail = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
    const cancel = detail.events.filter((item: { event_type: string }) => item.event_type === "CANCEL");
    expect(cancel).toHaveLength(1);
    expect(cancel[0]).toMatchObject({ offset_event_id: latest.id, amount: expectedAmount });
    expect(detail.status).toBe(resold ? "ACTIVE" : "CANCELLED");
  }
});

test("售出部分退款回库后再次取消入库按买入流水处理", async ({ page, request }) => {
  const apiBase = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const writeHeaders = () => ({ ...headers, "Idempotency-Key": crypto.randomUUID() });
  const pools = await (await request.get(`${apiBase}/pools`, { headers })).json();
  const pool = pools.find((item: { name: string }) => item.name === "投资款荷包");
  expect(pool).toBeTruthy();
  const created = await request.post(`${apiBase}/orders`, { headers: writeHeaders(), data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-01-01",
    account_snapshot: { game_account: `partial-return-${Date.now()}`, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const order = await created.json();
  const eventsUrl = `${apiBase}/orders/${order.id}/events`;
  const post = async (data: Record<string, unknown>) => {
    const response = await request.post(eventsUrl, { headers: writeHeaders(), data });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).event;
  };
  const buy = await post({ event_type: "BUY", amount: "100", occurred_on: "2026-01-01", pool_id: pool.id });
  const sale = await post({ event_type: "SELL", amount: "200", occurred_on: "2026-01-02", pool_id: pool.id });
  await post({ event_type: "CANCEL", amount: "50", occurred_on: "2026-01-03", pool_id: pool.id,
    offset_event_id: sale.id, finalize_sale_cancel: true, reason: "客户部分退款回库" });
  const returned = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
  expect(returned.status).toBe("ACTIVE");
  expect(returned.events.find((item: { id: number }) => item.id === sale.id).cancellable_amount).toBe("150.00");
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  await page.getByRole("row").filter({ hasText: order.order_no }).first().getByRole("button", { name: "取消", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `取消 · ${order.order_no}` });
  await expect(dialog.getByLabel("退回金额")).toHaveValue("100.00");
  await dialog.getByLabel("取消原因").fill("取消回库库存");
  const pending = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/inventory-offsale`) && r.request().method() === "POST", { timeout: 10000 });
  await dialog.getByRole("button", { name: "确认取消" }).click();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ offset_event_id: buy.id, amount: "100.00", pool_id: pool.id });
  const result = await (await request.get(`${apiBase}/orders/${order.id}`, { headers })).json();
  expect(result.status).toBe("CANCELLED");
  const cancelled = result.events.filter((item: { event_type: string }) => item.event_type === "CANCEL");
  expect(cancelled).toHaveLength(2);
  expect(cancelled.map((item: { offset_event_id: number }) => item.offset_event_id)).toEqual([sale.id, buy.id]);
  const flows = await (await request.get(`${apiBase}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(flows.items.map((flow: { direction: string; amount: string }) => `${flow.direction}:${flow.amount}`).sort())
    .toEqual(["IN:100.00", "IN:200.00", "OUT:100.00", "OUT:50.00"]);
});
