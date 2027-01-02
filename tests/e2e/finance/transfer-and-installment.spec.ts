import { expectUnallocatedProfit } from "../support/order-profit";
import { fillOrderAccount } from "../support/order-account";
import { uploadDeliveryProof } from "../support/delivery-proof";
import { submitWithoutReceipt } from "../support/write-confirmation";
import { selectParty } from "../support/party-selection";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { navItem } from "../support/api-stub";

test("资金划转回执丢失后只提交一次，刷新后资金总额不变", { tag: "@core" }, async ({ page }) => {
  await page.goto("/");
  const initialOverview = page.waitForResponse(r => r.url().includes("/api/finance/overview") && r.request().method() === "GET");
  await navItem(page, "资金中心").click();
  const overview = await initialOverview;
  expect(overview.status()).toBe(200);
  await expect(page.getByRole("button", { name: "查看投资款荷包账户明细", exact: true })).toBeVisible();
  const transfer = page.getByRole("button", { name: "划转", exact: true });
  await expect(transfer).toBeEnabled();
  const total = page.locator(".ui-stat").filter({ hasText: "资金总额" });
  await expect(total).not.toContainText("—");
  const before = await total.textContent();
  await transfer.click();
  const dialog = page.getByRole("dialog", { name: "资金账户划转" });
  await dialog.getByRole("combobox", { name: /转出资金账户/ }).click();
  await page.getByTitle("利润荷包", { exact: true }).last().click();
  await dialog.getByRole("combobox", { name: /转入资金账户/ }).click();
  await page.getByTitle("投资款荷包", { exact: true }).last().click();
  await dialog.getByLabel("划转金额").fill("1.00");
  const refreshed = page.waitForResponse(r => r.url().endsWith("/finance/overview") && r.request().method() === "GET");
  await Promise.all([
    submitWithoutReceipt(page, "/api/transfers", dialog.getByRole("button", { name: "确认划转" })),
    expect(page.getByText("资金账户划转已登记：利润荷包 → 投资款荷包，¥1.00", { exact: true })).toBeVisible(),
  ]);
  await expect(dialog).toBeHidden();
  expect((await refreshed).status()).toBe(200);
  await expect(total).toHaveText(before!);
});

async function verifyRecoveryInstallment(page: Page, request: APIRequestContext) {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
  const headers = { "X-Dev-User": "admin" };
  const gameAccount = `e2e-instal-ui-${Date.now()}`;
  const game = `回收游戏-${Date.now()}`;
  const configured = await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } });
  expect(configured.status()).toBe(201);
  const buyer = `分期买家-${Date.now()}`;
  expect((await request.post(`${base}/customers`, { headers, data: { display_name: buyer } })).status()).toBe(201);
  await page.goto("/");
  await page.getByText("自营·回收").first().click();
  const createModal = page.getByRole("dialog");
  await fillOrderAccount(page, createModal, game, gameAccount);
  await createModal.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await createModal.getByLabel("有无二次").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("无", { exact: true }).click();
  await selectParty(page, request, createModal, "customer", `回收客户-${Date.now()}`);
  await createModal.locator("#recovery_price").fill("100");
  await createModal.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").click();
  await page.locator("#payment_pool_id_list [role=option]").first().click();
  const createResponse = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await createModal.getByRole("button", { name: "创建订单" }).click();
  const created = await createResponse;
  expect(created.status()).toBe(201);
  const order = await created.json();
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) }).getByRole("button", { name: "售出" }).click();
  const sale = page.getByRole("dialog", { name: "售出回收账号" });
  await selectParty(page, request, sale, "customer", buyer);
  await sale.getByLabel("售出金额").fill("200");
  await sale.getByText("分期付款").click();
  await sale.getByLabel("首付金额").fill("50");
  await sale.getByLabel("服务费总额").fill("20");
  await sale.getByLabel("分期期数").fill("3");
  await expect(sale.getByLabel("第 1 期到期日")).toHaveCount(0);
  await expect(sale.getByLabel("第 2 期到期日")).toBeVisible();
  await expect(sale.getByLabel("第 3 期到期日")).toBeVisible();
  const fee = sale.getByLabel("每期服务费");
  await expect(fee).toHaveValue("10.00");
  await fee.fill("11");
  await fee.clear();
  await fee.press("Tab");
  await expect(fee).toHaveValue("10.00");
  const amount = sale.getByLabel("每期金额");
  await amount.fill("86");
  await amount.clear();
  await amount.pressSequentially("85");
  await expect(amount).toHaveValue("85");
  await fee.fill("10");
  const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
  await sale.getByRole("button", { name: "确认售出" }).click();
  const response = await sold;
  expect(response.status()).toBe(201);
  const installment = await response.json();
  expect(Number(installment.service_fee)).toBe(20);
  expect(Number(installment.per_period_service_fee)).toBe(10);
  expect(Number(installment.paid_amount)).toBe(50);
  await page.goto("/#/business/collections");
  const row = page.getByRole("row").filter({ hasText: installment.inst_no });
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("tooltip").getByRole("button", { name: "换绑交付", exact: true })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  await row.getByRole("button", { name: "登记收款" }).click();
  const dialog = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
  const waitForPaymentAccount = async (form: Locator) => {
    const account = form.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: /本次收款账户/ }) });
    await expect(account.locator(".ant-select-selection-item")).toHaveText(/\S/);
    await expect(form.locator(".ant-select-selection-item-content").first()).toBeVisible();
  };
  await waitForPaymentAccount(dialog);
  await dialog.getByLabel("本次实收").fill("35");
  const payment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "确认收款" }).click();
  const paymentResponse = await payment;
  expect(paymentResponse.status()).toBe(200);
  const detail = await paymentResponse.json();
  expect(detail.installment.operation_operators).toEqual(expect.arrayContaining([
    expect.objectContaining({ period_no: 1, flow_no: expect.stringMatching(/^SR/), direction: "IN",
      amount: "35.00", pool_name: expect.any(String) }),
  ]));
  expect(Number(detail.installment.paid_amount)).toBe(85);
  expect(detail.installment.status).toBe("ACTIVE");
  expect(Number(detail.schedule.received_amount)).toBe(35);
  await expect(dialog).toBeHidden();
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("tooltip").getByRole("button", { name: "换绑交付", exact: true })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  {
    const beforeInvalid = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
    await row.getByRole("button", { name: "登记收款" }).click();
    await dialog.getByRole("combobox", { name: "期次" }).click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText(/^第 3 期/).click();
    await waitForPaymentAccount(dialog);
    await dialog.getByLabel("本次实收").fill("90");
    await dialog.getByRole("button", { name: "确认收款" }).click();
    await expect(dialog.getByText("本次实收不能超过 ¥85.00")).toBeVisible();
    const afterInvalid = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
    expect(afterInvalid.items).toEqual(beforeInvalid.items);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog", { name: "放弃未保存的修改？" }).getByRole("button", { name: "放弃修改" }).click();
    await expect(dialog).toBeHidden();
    await row.getByRole("button", { name: "更多" }).click();
    await expect(page.getByRole("tooltip").getByRole("button", { name: "换绑交付", exact: true })).toBeDisabled();
    await row.getByRole("button", { name: "更多" }).click();
  }
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const interimReport = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(interimReport).toHaveCount(0);
  await page.goto("/#/business/collections");
  {
    await row.getByRole("button", { name: "更多" }).click();
    await page.getByRole("tooltip").getByRole("button", { name: "提前结清", exact: true }).click();
    const settle = page.getByRole("dialog", { name: `提前结清 · ${installment.inst_no}` });
    await expect(settle.getByText(/本次收款金额.*逐期记入所选账户/)).toBeVisible();
    await waitForPaymentAccount(settle);
    const settled = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/settle-early`) && r.request().method() === "POST");
    await settle.getByRole("button", { name: "确认提前结清" }).click();
    const settledResponse = await settled;
    expect(settledResponse.status()).toBe(200);
    const result = await settledResponse.json();
    expect(result.status).toBe("SETTLED");
    expect(Number(result.paid_amount)).toBe(220);
    expect(Number(result.remaining_receivable)).toBe(0);
    await expect(settle).toBeHidden();
    await row.getByRole("button", { name: "更多" }).click();
    await expect(page.getByRole("tooltip").getByRole("button", { name: "提前结清", exact: true })).toBeDisabled();
    await row.getByRole("button", { name: "更多" }).click();
    const beforeRetry = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
    const original = settledResponse.request();
    const replay = await request.post(`${base}/installments/${installment.id}/settle-early`, {
      headers: { ...headers, "Idempotency-Key": original.headers()["idempotency-key"] },
      data: original.postDataJSON(),
    });
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toEqual(result);
    const retry = await request.post(`${base}/installments/${installment.id}/settle-early`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { ...original.postDataJSON(), paid_on: "2026-01-01" } });
    expect(retry.status()).toBe(409);
    const afterRetry = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
    expect(afterRetry.items).toEqual(beforeRetry.items);
  }
  const flowsBefore = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
  await row.getByRole("button", { name: "换绑交付" }).click();
  const delivery = page.getByRole("dialog", { name: `换绑交付 · ${installment.inst_no}` });
  let deliveryRequests = 0;
  page.on("request", r => { if (r.url().endsWith(`/installments/${installment.id}/deliver`) && r.method() === "POST") deliveryRequests += 1; });
  await delivery.getByLabel("换绑说明").fill("页面联调交付");
  await delivery.getByRole("button", { name: "确认交付" }).click();
  await expect(delivery.getByText("请上传换绑凭证")).toBeVisible();
  expect(deliveryRequests).toBe(0);
  await uploadDeliveryProof(delivery);
  const delivered = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/deliver`) && r.request().method() === "POST");
  await delivery.getByRole("button", { name: "确认交付" }).click();
  const deliveryResponse = await delivered;
  expect(deliveryResponse.status()).toBe(200);
  const deliveredInstallment = await deliveryResponse.json();
  expect(deliveredInstallment.status).toBe("DELIVERED");
  expect(Number(deliveredInstallment.paid_amount)).toBe(220);
  const deliveryRequest = deliveryResponse.request();
  const deliveryReplay = await request.post(`${base}/installments/${installment.id}/deliver`, {
    headers: { ...headers, "Idempotency-Key": deliveryRequest.headers()["idempotency-key"] },
    data: deliveryRequest.postDataJSON(),
  });
  expect(deliveryReplay.status()).toBe(200);
  expect(await deliveryReplay.json()).toEqual(deliveredInstallment);
  const flowsAfter = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
  expect(flowsAfter.items.length).toBe(flowsBefore.items.length);
  await expect(delivery).toBeHidden();
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const financeRows = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(financeRows).toHaveCount(5);
  await expect(financeRows.getByRole("cell", { name: "85.00", exact: true })).toHaveCount(1);
  await expect(financeRows.getByRole("cell", { name: "50.00", exact: true })).toHaveCount(2);
  await expect(financeRows.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
  await expect(financeRows.getByRole("cell", { name: "35.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const reportRow = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(reportRow).toBeVisible();
  for (const amount of ["220.00", "100.00"]) await expect(reportRow.getByRole("cell", { name: amount, exact: true })).toBeVisible();
  await expectUnallocatedProfit(reportRow, "120.00");
}

test("回收分期部分收款后提前结清，各期实收与利润一致", { tag: "@core" }, async ({ page, request }) => {
  await verifyRecoveryInstallment(page, request);
});
