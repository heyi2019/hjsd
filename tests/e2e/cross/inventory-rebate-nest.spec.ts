import { orderParticipant } from "../support/order-participant";
import { chooseLedgerAction } from "../support/order-ledger";
import { expect, test, type Request } from "@playwright/test";

// 使用隔离测试库，验证库存和台账共用的返点行内编辑及历史收入保留。
const API_BASE = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
const ADMIN = { "X-Dev-User": "admin" };
test.use({ actionTimeout: 8_000, hasTouch: true });

test("返点行内编辑保留登记草稿及关联收入", async ({ page, request }) => {
  test.setTimeout(90_000);
  const gameAccount = `e2e-rebate-inline-${Date.now()}`;
  const orderRes = await request.post(`${API_BASE}/orders`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { order_type: "HS", ...orderParticipant("HS"), account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: gameAccount, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] }, trade_date: "2026-11-01" },
  });
  expect(orderRes.status(), await orderRes.text()).toBe(201);
  const order = (await orderRes.json()) as { id: number; order_no: string };
  const created = await request.post(`${API_BASE}/rebates`, {
    headers: { ...ADMIN, "Idempotency-Key": `rebate-${order.id}` },
    data: { source_order_id: order.id, rebate_type: "BUY", amount: "100.00",
      collected_on: "2026-11-01", channel: "买号返点", operator_user_ids: [1] },
  });
  expect(created.status(), await created.text()).toBe(201);
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: gameAccount, exact: true }) }).first();
  await expect(row).toBeVisible();
  await row.getByLabel("返点").click();
  const modal = page.getByRole("dialog", { name: /登记返点/ });
  const table = modal.getByRole("table", { name: "返点明细表" });
  await expect(table.getByText("100.00")).toBeVisible();
  const draft = modal.getByLabel("返点金额");
  await draft.fill("77.00");
  await table.getByRole("button", { name: "编辑" }).click();
  await expect(page.getByRole("dialog", { name: /编辑返点/ })).toHaveCount(0);
  await expect(table.getByLabel("编辑返点时间")).toBeVisible();
  await table.getByLabel("编辑返点金额").fill("125.50");
  await table.getByRole("button", { name: "取消" }).click();
  await expect(table.getByText("100.00")).toBeVisible();
  await expect(draft).toHaveValue("77.00");
  await table.getByRole("button", { name: "编辑" }).click();
  await table.getByLabel("编辑返点金额").fill("125.50");
  await table.getByLabel("编辑返点时间").fill("2026-11-02 14:32");
  await table.getByLabel("编辑返点时间").press("Enter");
  await table.getByRole("button", { name: "保存" }).click();
  await expect(table.getByText("125.50")).toBeVisible();
  await expect(table.getByText("2026-11-02 14:32")).toBeVisible();
  await expect(draft).toHaveValue("77.00");
  await expect(table.getByRole("button", { name: "删除" })).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(draft).toHaveValue("77.00");
  const detail = await (await request.get(`${API_BASE}/orders/${order.id}/execution-detail`, { headers: ADMIN })).json();
  const event = detail.orders[0].events.find((item: { event_type: string }) => item.event_type === "REBATE");
  expect(event.amount).toBe("125.50");
  expect(event.cashflows).toHaveLength(1);
  expect(event.cashflows[0].amount).toBe("125.50");
  expect(event.occurred_at).toBe("2026-11-02T14:32:00");
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  const ledgerRow = page.getByRole("row").filter({ hasText: order.order_no }).first();
  await chooseLedgerAction(ledgerRow, "返点");
  await table.getByRole("button", { name: "编辑" }).click();
  await table.getByLabel("编辑返点金额").fill("130.00");
  await table.getByRole("button", { name: "保存" }).click();
  await expect(table.getByText("130.00")).toBeVisible();
  await modal.getByRole("button", { name: "Close" }).click();
  await expect(modal).toBeHidden();
  await chooseLedgerAction(ledgerRow, "编辑");
  // 资金明细已改为独立表格：返点行走「编辑」按钮进入行内编辑，金额 label 为「编辑金额」。
  await expect(page.locator(".inventory-execution-table").getByRole("row").filter({ hasText: "返点" })).toHaveCount(0);
  const rebateRow = page.locator(".cashflow-details-table tbody").getByRole("row");
  await expect(rebateRow).toHaveCount(1);
  await expect(rebateRow).toContainText("130.00");
  await rebateRow.getByRole("button", { name: "编辑" }).click();
  const financeAmount = page.getByLabel("编辑金额", { exact: true }).first();
  await expect(financeAmount).toHaveValue("130.00");
  await financeAmount.fill("132.00");
  const save = page.waitForResponse((response) => response.url().includes(`/orders/${order.id}/cashflow-details/`) && response.request().method() === "PATCH");
  await rebateRow.getByRole("button", { name: "保存", exact: true }).click();
  expect((await save).status()).toBe(200);
  const summary = page.getByRole("region", { name: "资金明细", exact: true }).locator(".ui-amount-count-summary:visible");
  await expect(summary).toContainText("132.00");
  const updatedRebates = await (await request.get(`${API_BASE}/rebates?source_order_id=${order.id}`, { headers: ADMIN })).json();
  expect(updatedRebates[0].amount).toBe("132.00");
  const expense = await request.post(`${API_BASE}/orders/${order.id}/cashflows`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { pool_id: event.cashflows[0].pool_id, occurred_on: "2026-11-01", direction: "OUT", category: "OTHER",
      amount: "25.00", note: "手续费", operator_user_ids: [1] },
  });
  expect(expense.status(), await expense.text()).toBe(201);
  const manual = await expense.json();
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await page.getByRole("button", { name: new RegExp(order.order_no) }).click();
  const flows = page.getByRole("table", { name: "资金明细表" });
  const incomeRow = flows.getByRole("row").filter({ has: page.getByRole("cell", { name: "收入", exact: true }) });
  const expenseRow = flows.getByRole("row").filter({ has: page.getByRole("cell", { name: "支出", exact: true }) });
  const incomeAmount = incomeRow.getByLabel(`编辑金额 ${event.cashflows[0].flow_no}`, { exact: true });
  const expenseAmount = expenseRow.getByLabel(`编辑金额 ${manual.flow_no}`, { exact: true });
  const expenseNote = expenseRow.getByLabel(`编辑收支备注 ${manual.flow_no}`, { exact: true });
  const writes: Request[] = [];
  page.on("request", req => {
    if (req.method() === "PATCH" && (req.url().includes(`/orders/${order.id}/`) || req.url().includes("/rebates/"))) writes.push(req);
  });
  async function editInventory() {
    await page.getByRole("button", { name: "操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    await expect(incomeAmount).toHaveValue("132.00");
    await expect(expenseAmount).toHaveValue("25.00");
    await expect(expenseNote).toHaveValue("手续费");
    await expect(flows.getByRole("columnheader", { name: "操作", exact: true })).toHaveCount(0);
    await expect(flows.getByRole("button", { name: /^(编辑|保存|取消)$/ })).toHaveCount(0);
  }
  await editInventory();
  await incomeAmount.fill("133.00");
  await expenseNote.fill("取消的费用草稿");
  await page.getByRole("button", { name: /^取\s*消$/ }).click();
  await expect(incomeRow).toContainText("132.00");
  await expect(expenseRow).toContainText("手续费");
  expect(writes).toHaveLength(0);
  await editInventory();
  await incomeAmount.fill("134.00");
  await expenseAmount.fill("26.50");
  await expenseNote.fill("平台手续费");
  const saved = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/execution-edit`) && r.request().method() === "PATCH");
  await page.getByRole("button", { name: "保存修改" }).click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(200);
  await expect(incomeRow).toContainText("134.00");
  await expect(expenseRow).toContainText("26.50");
  await expect(expenseRow).toContainText("平台手续费");
  await expect(summary).toContainText("134.00");
  await expect(summary).toContainText("26.50");
  expect(writes).toHaveLength(1);
  const { cashflows, events } = writes[0].postDataJSON();
  expect(cashflows).toContainEqual(expect.objectContaining({ flow_no: manual.flow_no, amount: "26.50", note: "平台手续费" }));
  expect([...cashflows, ...events]).toHaveLength(2);
  expect([...cashflows, ...events]).toContainEqual(expect.objectContaining({ amount: "134.00" }));
  await page.getByRole("button", { name: "操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "返点", exact: true }).click();
  const rebateCard = table.getByRole("row").filter({ hasText: "买号返点" });
  await expect(rebateCard.getByText("134.00")).toBeVisible();
  await table.getByRole("button", { name: "编辑" }).click();
  await expect(rebateCard.getByLabel("编辑返点时间")).toBeVisible();
  await expect(rebateCard.getByRole("combobox", { name: "编辑操作人" })).toBeVisible();
  const mobileAmount = rebateCard.getByLabel("编辑返点金额");
  await mobileAmount.fill("135.00");
  for (const viewport of [{ width: 844, height: 390 }, { width: 320, height: 680 }]) {
    await page.setViewportSize(viewport);
    await expect(mobileAmount).toHaveValue("135.00");
    const fits = await rebateCard.evaluate(node => {
      const content = node.closest(".ant-table-content")!;
      const bounds = node.getBoundingClientRect();
      return content.scrollWidth <= content.clientWidth + 1
        && bounds.left >= -1 && bounds.right <= innerWidth + 1
        && node.scrollWidth <= node.clientWidth + 1;
    });
    expect(fits).toBe(true);
  }
  await table.getByRole("button", { name: "保存" }).click();
  await expect(table.getByText("135.00")).toBeVisible();
  await expect(table.getByRole("button", { name: "删除" })).toHaveCount(0);
  const remaining = await (await request.get(`${API_BASE}/rebates?source_order_id=${order.id}`, { headers: ADMIN })).json();
  expect(remaining).toHaveLength(1);
  const final = await (await request.get(`${API_BASE}/orders/${order.id}/execution-detail`, { headers: ADMIN })).json();
  expect(final.orders[0].rebates).toHaveLength(1);
});
