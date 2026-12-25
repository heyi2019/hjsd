import panels from "../../fixtures/shared/ui/panels.json";
import workspace from "../../fixtures/shared/ui/workspace.json";
import { installUiMock } from "../support/ui-mock";
import { fillOrderAccount } from "../support/order-account";
import { uploadDeliveryProof } from "../support/delivery-proof";
import { submitWithoutReceipt } from "../support/write-confirmation";
import { selectParty } from "../support/party-selection";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { navItem } from "../support/api-stub";


test("手机按需开启资金快捷登记，重载后可分别进入收支和押金且不改变桌面偏好", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const customize = page.getByRole("button", { name: "自定义工作台" });
  await customize.click();
  const drawer = page.getByRole("dialog", { name: "自定义工作台" });
  for (const name of ["工作室收支", "押金"]) {
    const option = drawer.getByRole("checkbox", { name });
    await expect(option).not.toBeChecked();
    await option.check();
  }
  await drawer.getByRole("button", { name: "保存布局" }).click();
  await expect(drawer).toBeHidden();
  await page.reload();
  for (const [entry, field] of [["工作室收支", "金额"], ["押金", "占用金额"]]) {
    await page.getByRole("button", { name: entry, exact: true }).click();
    const modal = page.getByRole("dialog");
    await expect(modal.getByLabel(field, { exact: true })).toBeEnabled();
    await modal.locator(".ant-modal-close").click();
    await expect(modal).toBeHidden();
  }
  await customize.click();
  await drawer.getByRole("button", { name: "恢复默认" }).click();
  await drawer.getByRole("button", { name: "保存布局" }).click();
  await expect(page.getByRole("button", { name: "押金", exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("button", { name: "押金", exact: true })).toBeVisible();
});

test("工资发放在桌面与窄屏切换时沿用同一期次和服务端合计", async ({ page }) => {
  await page.goto("/#/funds");
  const loaded = page.waitForResponse(response => response.url().includes("/api/payroll/periods/"));
  await page.getByRole("tab", { name: "工资发放" }).click();
  const response = await loaded;
  expect(response.status()).toBe(200);
  const { period_start, period_end, summary } = await response.json();
  const panel = page.getByRole("tabpanel", { name: "工资发放" });
  const amounts = [summary.payable, summary.paid, summary.remaining].map((value: string) =>
    value.replace(/\B(?=(\d{3})+\.)/g, ","));
  for (const width of [1440, 720, 641, 640, 480, 390, 360, 320, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const mobile = width <= 640;
    const period = panel.locator(".payroll-period");
    await expect(period).toBeVisible();
    await expect(period).toHaveText(`${period_start} 至 ${period_end}`);
    const values = panel.locator(mobile ? ".payroll-totals .ui-stat__value" : ".ui-stat__value");
    await expect(values).toHaveText(mobile ? amounts.map(value => `¥${value}`) : amounts);
    await expect(panel.getByRole("button", { name: "发薪日设置" })).toBeEnabled();
    if (width === 390) {
      const filter = panel.locator(".ui-filter-toggle");
      const date = panel.getByLabel("选择工资期次日期");
      await expect(filter).toHaveAttribute("aria-expanded", "false");
      await expect(date).toBeHidden();
      await expect(panel.getByRole("button", { name: "登记奖金/扣款", exact: true })).toBeVisible();
      await expect(panel.getByRole("button", { name: "新增工资项目", exact: true })).toBeVisible();
      await filter.click();
      await expect(date).toHaveValue(period_start);
      for (const name of ["本期", "上一期", "下一期"]) {
        await expect(panel.getByRole("button", { name, exact: true })).toBeEnabled();
      }
      await filter.click();
      await expect(date).toBeHidden();
      await expect(period).toBeVisible();

      const row = panel.locator(".h5-record").filter({ hasText: "未登记" }).first();
      const expand = row.getByRole("button", { name: "展开详情" });
      const bonus = row.getByRole("button", { name: "奖金/扣款", exact: true });
      await expect(expand).toHaveAttribute("aria-expanded", "false");
      await expect(bonus).toBeHidden();
      await expect.poll(() => row.evaluate(record => {
        const bounds = (key: string, tag = "dd") => {
          const range = document.createRange();
          range.selectNodeContents(record.querySelector(`[data-field-key="${key}"] ${tag}`)!);
          return range.getBoundingClientRect();
        };
        const sameLine = (a: DOMRect, b: DOMRect) => a.top < b.bottom && b.top < a.bottom && a.right <= b.left;
        const name = bounds("user_name"), status = bounds("status");
        const payable = bounds("payable"), remaining = bounds("remaining");
        return sameLine(name, status) && sameLine(payable, remaining) && payable.top > name.top
          && ["payable", "remaining"].every(key => Math.abs(bounds(key).left - bounds(key, "dt").right - 4) <= 1);
      }), { message: "员工与状态同排，第二行工资金额紧跟标签" }).toBe(true);
      await expand.click();
      await expect(bonus).toBeEnabled();
      await row.getByRole("button", { name: "收起详情" }).click();
      await expect(bonus).toBeHidden();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
});

test("资金划转回执丢失后只提交一次，刷新后资金总额不变", { tag: "@core" }, async ({ page }) => {
  await page.goto("/");
  const initialOverview = page.waitForResponse(r => r.url().includes("/api/finance/overview") && r.request().method() === "GET");
  await navItem(page, "资金中心").click();
  const overview = await initialOverview;
  expect(overview.status()).toBe(200);
  await expect(page.getByRole("cell", { name: "投资款荷包", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "划转" })).toBeEnabled();
  const total = page.locator(".ui-stat").filter({ hasText: "资金总额" });
  await expect(total).not.toContainText("—");
  const before = await total.textContent();
  await page.getByRole("button", { name: "划转" }).click();
  const dialog = page.getByRole("dialog", { name: "资金账户划转" });
  await dialog.getByRole("combobox", { name: /转出资金账户/ }).click();
  await page.getByTitle("利润荷包", { exact: true }).last().click();
  await dialog.getByRole("combobox", { name: /转入资金账户/ }).click();
  await page.getByTitle("投资款荷包", { exact: true }).last().click();
  await dialog.getByLabel("划转金额").fill("1.00");
  const refreshed = page.waitForResponse(r => r.url().endsWith("/finance/overview") && r.request().method() === "GET");
  await submitWithoutReceipt(page, "/api/transfers", dialog.getByRole("button", { name: "确认划转" }));
  await expect(page.getByText("资金账户划转已登记", { exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
  expect((await refreshed).status()).toBe(200);
  await expect(total).toHaveText(before!);
});

async function verifyRecoveryInstallment(page: Page, request: APIRequestContext, finish: "pay" | "waive" | "partialWaive" | "settle") {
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
  await sale.getByLabel("分期期数").fill("2");
  await sale.getByLabel("每期金额").fill("85");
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
  await dialog.getByLabel("本次实收").fill(finish === "settle" ? "35" : "85");
  const payment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "确认收款" }).click();
  const paymentResponse = await payment;
  expect(paymentResponse.status()).toBe(200);
  const detail = await paymentResponse.json();
  expect(detail.installment.operation_operators).toEqual(expect.arrayContaining([
    expect.objectContaining({ period_no: 1, flow_no: expect.stringMatching(/^SR/), direction: "IN",
      amount: finish === "settle" ? "35.00" : "85.00", pool_name: expect.any(String) }),
  ]));
  expect(Number(detail.installment.paid_amount)).toBe(finish === "settle" ? 85 : 135);
  expect(detail.installment.status).toBe("ACTIVE");
  expect(Number(detail.schedule.received_amount)).toBe(finish === "settle" ? 35 : 85);
  await expect(dialog).toBeHidden();
  await row.getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("tooltip").getByRole("button", { name: "换绑交付", exact: true })).toBeDisabled();
  await row.getByRole("button", { name: "更多" }).click();
  if (finish === "settle") {
    const beforeInvalid = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
    await row.getByRole("button", { name: "登记收款" }).click();
    await dialog.getByRole("combobox", { name: "期次" }).click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("第 2 期", { exact: true }).click();
    await waitForPaymentAccount(dialog);
    await dialog.getByLabel("本次实收").fill("90");
    const rejected = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "确认收款" }).click();
    expect((await rejected).status()).toBe(422);
    await expect(dialog.getByText("第 2 期可登记金额 85.00")).toBeVisible();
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
  if (finish === "pay") {
    await row.getByRole("button", { name: "登记收款" }).click();
    await waitForPaymentAccount(dialog);
    await dialog.getByLabel("本次实收").fill("85");
    const finalPayment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "确认收款" }).click();
    const finalResponse = await finalPayment;
    expect(finalResponse.status()).toBe(200);
    const finalDetail = await finalResponse.json();
    expect(Number(finalDetail.installment.paid_amount)).toBe(220);
    expect(finalDetail.installment.status).toBe("SETTLED");
    expect(Number(finalDetail.schedule.received_amount)).toBe(85);
    await expect(dialog).toBeHidden();
  } else if (finish === "settle") {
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
  } else {
    await row.locator(".ant-table-row-expand-icon").click();
    const firstPeriod = page.locator(".ant-table-expanded-row tr.ant-table-row").filter({ has: page.getByText("第 1 期", { exact: true }) });
    const secondPeriod = page.locator(".ant-table-expanded-row tr.ant-table-row").filter({ has: page.getByText("第 2 期", { exact: true }) });
    await expect(firstPeriod.getByRole("button", { name: "减免" })).toBeDisabled();
    await secondPeriod.getByRole("button", { name: "减免" }).click();
    const waiver = page.getByRole("dialog", { name: "期次减免 · 第 2 期" });
    await expect(waiver.getByText("已收款的期次不可减免；减免额不得超过该期未收金额，未减免部分仍需收款。")).toBeVisible();
    await waiver.getByLabel("减免原因").fill("经审批减免未收期款");
    await waiver.getByLabel("减免金额").fill("86");
    const rejected = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/schedules/2/waive`) && r.request().method() === "POST");
    await waiver.getByRole("button", { name: "确认减免" }).click();
    expect((await rejected).status()).toBe(422);
    await expect(waiver.getByText("减免金额超过未收金额")).toBeVisible();
    await waiver.getByLabel("减免金额").fill(finish === "partialWaive" ? "35" : "85");
    const waived = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/schedules/2/waive`) && r.request().method() === "POST");
    await waiver.getByRole("button", { name: "确认减免" }).click();
    const waivedResponse = await waived;
    expect(waivedResponse.status()).toBe(200);
    const waiverResult = await waivedResponse.json();
    expect(Number(waiverResult.waived_amount)).toBe(finish === "partialWaive" ? 35 : 85);
    const waiverRequest = waivedResponse.request();
    const replay = await request.post(`${base}/installments/${installment.id}/schedules/2/waive`, {
      headers: { ...headers, "Idempotency-Key": waiverRequest.headers()["idempotency-key"] },
      data: waiverRequest.postDataJSON(),
    });
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toEqual(waiverResult);
    await expect(waiver).toBeHidden();
    if (finish === "partialWaive") {
      await row.getByRole("button", { name: "更多" }).click();
      await expect(page.getByRole("tooltip").getByRole("button", { name: "换绑交付", exact: true })).toBeDisabled();
      await row.getByRole("button", { name: "更多" }).click();
      const beforeRemainder = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
      expect(beforeRemainder.items).toHaveLength(3);
      await row.getByRole("button", { name: "登记收款" }).click();
      await dialog.getByLabel("本次实收").fill("51");
      const rejectedPayment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
      await dialog.getByRole("button", { name: "确认收款" }).click();
      expect((await rejectedPayment).status()).toBe(422);
      await expect(dialog.getByText(/收款金额超过剩余应收/)).toBeVisible();
      const afterRejection = await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json();
      expect(afterRejection.items).toEqual(beforeRemainder.items);
      await dialog.getByLabel("本次实收").fill("50");
      const remainingPayment = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
      await dialog.getByRole("button", { name: "确认收款" }).click();
      const remainingResponse = await remainingPayment;
      expect(remainingResponse.status()).toBe(200);
      const remainingDetail = await remainingResponse.json();
      expect(remainingDetail.installment.status).toBe("SETTLED");
      expect(Number(remainingDetail.installment.paid_amount)).toBe(185);
      expect(Number(remainingDetail.schedule.received_amount)).toBe(50);
      await expect(dialog).toBeHidden();
    }
    await expect(row.getByRole("button", { name: "换绑交付" })).toBeEnabled();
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
  expect(Number(deliveredInstallment.paid_amount)).toBe(finish === "waive" ? 135 : finish === "partialWaive" ? 185 : 220);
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
  await expect(financeRows).toHaveCount(finish === "settle" ? 5 : finish === "waive" ? 3 : 4);
  await expect(financeRows.getByRole("cell", { name: "85.00", exact: true })).toHaveCount(finish === "pay" ? 2 : 1);
  await expect(financeRows.getByRole("cell", { name: "50.00", exact: true })).toHaveCount(finish === "settle" || finish === "partialWaive" ? 2 : 1);
  await expect(financeRows.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
  if (finish === "settle") await expect(financeRows.getByRole("cell", { name: "35.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const reportRow = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(reportRow).toBeVisible();
  for (const amount of [finish === "waive" ? "135.00" : finish === "partialWaive" ? "185.00" : "220.00", "100.00", finish === "waive" ? "35.00" : finish === "partialWaive" ? "85.00" : "120.00"]) await expect(reportRow.getByRole("cell", { name: amount, exact: true })).toBeVisible();
}

test("分期页面收款结清后交付，不重复产生流水", async ({ page, request }) => {
  await verifyRecoveryInstallment(page, request, "pay");
});

test("分期未收期次减免后交付，利润仅统计实收", async ({ page, request }) => {
  await verifyRecoveryInstallment(page, request, "waive");
});

test("分期部分减免后收清余额，资金和利润只统计实收", async ({ page, request }) => {
  await verifyRecoveryInstallment(page, request, "partialWaive");
});

test("回收分期部分收款后提前结清，各期实收与利润一致", { tag: "@core" }, async ({ page, request }) => {
  await verifyRecoveryInstallment(page, request, "settle");
});

test("资金明细展示接口登记的真实流水", async ({ page, request }) => {
  const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
  const headers = { "X-Dev-User": "admin" };
  const pools = await (await request.get(`${base}/pools`, { headers })).json() as Array<{ id: number; code: string; name: string }>;
  const pool = pools.find((item) => item.name === "投资款荷包");
  expect(pool).toBeTruthy();
  expect(pool!.code).toMatch(/^pool_\d{2,}$/);
  const note = `页面联调资金明细-${Date.now()}`;
  const created = await request.post(`${base}/cashflows`, { headers: { ...headers, "Idempotency-Key": `cashflow-${Date.now()}` }, data: {
    pool_id: pool!.id, occurred_on: "2026-10-17", direction: "IN", category: "OTHER",
    amount: "12", note,
  } });
  expect(created.status()).toBe(201);
  const flow = await created.json();
  await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await navItem(page, "资金中心").click();
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  await page.getByRole("searchbox", { name: "流水搜索" }).fill(note);
  await page.getByRole("searchbox", { name: "流水搜索" }).press("Enter");
  const row = page.locator(".ant-table-row").filter({ hasText: flow.flow_no });
  await expect(row).toBeVisible({ timeout: 5000 });
  await expect(row).toContainText(note);
  const summary = page.locator(".ui-amount-count-summary");
  await expect(summary.locator('[data-direction="income"] .ui-amount-count-summary__count')).toHaveText("1 笔");
  await expect(summary.locator('[data-direction="expense"] .ui-amount-count-summary__count')).toHaveText("0 笔");
  const expand = row.locator(".ant-table-row-expand-icon");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".ui-table-expanded-content").getByRole("button", { name: "复制流水号" })).toBeVisible();
});


test("资金对账页面提交差异并核销", async ({ page, request }) => {
  const poolName = `对账验收-${crypto.randomUUID()}`;
  const headers = { "X-Dev-User": "admin" };
  const pool = await request.post(`${process.env.ERP_E2E_API_BASE}/pools`, {
    headers, data: { name: poolName },
  });
  expect(pool.status()).toBe(201);
  await page.goto("/");
  await navItem(page, "资金中心").click();
  await page.getByRole("tab", { name: "对账" }).click();
  await page.getByRole("button", { name: "新增对账" }).click();
  const dialog = page.getByRole("dialog", { name: "新增资金对账" });
  await dialog.getByRole("combobox", { name: "资金账户" }).locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
  const preview = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/reconciliations/preview"));
  await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").filter({ hasText: poolName }).click();
  const previewResponse = await preview;
  expect(previewResponse.status()).toBe(200);
  await expect(dialog.getByLabel("对账账户")).toHaveCount(0);
  await dialog.getByLabel("账面余额").fill("0");
  const difference = dialog.locator(".reconciliation-modal__difference strong");
  await expect(difference).toHaveText("0.00");
  const receipt = await request.post(`${process.env.ERP_E2E_API_BASE}/cashflows`, {
    headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
    data: {
      pool_id: (await pool.json()).id,
      occurred_on: new URL(previewResponse.url()).searchParams.get("reconciled_on"),
      direction: "IN", category: "OTHER", amount: "20.00",
    },
  });
  expect(receipt.status()).toBe(201);
  const rejected = page.waitForResponse(r => r.url().endsWith("/reconciliations") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "提交对账" }).click();
  expect((await rejected).status()).toBe(422);
  await expect(difference).toHaveText("-20.00");
  await dialog.getByLabel("差异原因").fill("页面联调对账差异");
  const create = page.waitForResponse(r => r.url().endsWith("/reconciliations") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "提交对账" }).click();
  const created = await create;
  expect(created.status()).toBe(201);
  const reconciliation = await created.json();
  expect(reconciliation).toMatchObject({ status: "OPEN", system_balance: "20.00", statement_balance: "0.00", difference: "-20.00" });
  const snapshots = await request.get(`${process.env.ERP_E2E_API_BASE}/balance-snapshots`, {
    headers, params: { pool_id: reconciliation.pool_id },
  });
  expect(snapshots.status()).toBe(200);
  expect(await snapshots.json()).toEqual([expect.objectContaining({ reconciliation_id: reconciliation.id, balance: "20.00" })]);
  await expect(dialog).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: poolName });
  await row.getByRole("button", { name: /核\s*销/ }).click();
  const resolveDialog = page.getByRole("dialog", { name: "核销对账差异" });
  await resolveDialog.locator("textarea").fill("页面联调核销");
  const resolved = page.waitForResponse(r => r.url().endsWith(`/reconciliations/${reconciliation.id}/resolve`) && r.request().method() === "POST");
  await resolveDialog.getByRole("button", { name: "确认核销" }).click();
  const result = await resolved;
  expect(result.status()).toBe(200);
  expect((await result.json()).status).toBe("RESOLVED");
});

test("空资金池填零直接对平", async ({ page, request }) => {
  const poolName = `空账户-${crypto.randomUUID()}`;
  const pool = await request.post(`${process.env.ERP_E2E_API_BASE}/pools`, {
    headers: { "X-Dev-User": "admin" }, data: { name: poolName },
  });
  expect(pool.status()).toBe(201);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "对账", exact: true }).click();
  await page.getByRole("button", { name: "新增对账" }).click();
  const dialog = page.getByRole("dialog", { name: "新增资金对账" });
  await dialog.getByRole("combobox", { name: "资金账户" }).locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
  await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").filter({ hasText: poolName }).click();
  await dialog.getByLabel("账面余额").fill("0");
  await dialog.getByRole("button", { name: "提交对账" }).click();
  const row = page.getByRole("row").filter({ hasText: poolName });
  await expect(row).toContainText("已对平");
  await expect(row.getByRole("button", { name: "核销" })).toHaveCount(0);
});

test("总览的账户余额、本期流出和待核销差异在两端打开对应明细", {
  tag: ["@mock-ui", "@v-finance-overview", "@v-finance-cashflow", "@v-finance-reconciliation"],
}, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  const overview = workspace["finance/overview"];
  await page.route("**/api/finance/overview", route => route.fulfill({ json: { ...overview, period: {
    ...overview.period, inflow: "12.00", outflow: "12.00", daily: Array.from({ length: 8 }, (_, i) => ({
      day: "2026-12-" + (16 + i), inflow: i === 5 ? "12.00" : "0.00", outflow: i === 5 ? "12.00" : "0.00",
    })),
  } } }));
  let emptyBalance = false;
  await page.route("**/api/finance/overview/balance-trend", route => route.fulfill({ json: { days: emptyBalance ? [] : [
    { day: "2026-12-22", balance: "2000.00", accounts: [{ pool_id: 1, balance: "2000.00", adjustment: "10.00", calibrated: true }] },
    { day: "2026-12-23", balance: overview.available, accounts: [{ pool_id: 1, balance: overview.available, adjustment: "10.00", calibrated: false }] },
  ] } }));
  await page.route(/\/api\/cashflows(?:\?|$)/, route => {
    const income = new URL(route.request().url()).searchParams.get("direction") === "IN";
    return route.fulfill({ json: {
    items: [{ id: 101, flow_no: income ? "SR00101" : "ZC00101", pool_id: 1, order_id: 11, order_no: "HS0011",
      direction: income ? "IN" : "OUT", amount: "12.00", occurred_on: "2026-12-21", category: "BUY", ledger_type: "BUSINESS" }],
    total: 1, total_in: income ? "12.00" : "0.00", total_out: income ? "0.00" : "12.00", count_in: income ? 1 : 0, count_out: income ? 0 : 1,
  } }); });
  await page.route("**/api/auth/me", route => route.fulfill({ json: {
    ...workspace["auth/me"], role: "OPERATOR", owner_scope: "SELF",
    permissions: workspace["auth/me"].permissions.filter(code => code !== "cashflow.read.studio"),
  } }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/funds");
    if (width === 390) await page.reload();
    const panel = page.getByRole("tabpanel", { name: "总览", exact: true });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "总览", exact: true })).toHaveCount(0);
    await page.getByText("可用余额", { exact: true }).filter({ visible: true }).and(page.locator(".ant-segmented-item-label")).click();
    await expect(page.getByText(/期末余额 2,025.00 元/)).toBeVisible();
    await page.getByRole("combobox", { name: "余额趋势账户" }).click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "投资款荷包" }).click();
    const balanceChart = page.getByRole("img", { name: "每日可用余额" });
    await expect(balanceChart.locator("title")).toHaveText("2026-12-22 余额校准");
    const trendClass = width === 390 ? "h5-report-trend" : "desktop-trend";
    const trend = page.locator(`.${trendClass}`).filter({ has: balanceChart });
    const axis = trend.locator(`.${trendClass}__axis`);
    await expect(axis).toHaveCSS("flex-direction", "column-reverse");
    await expect.poll(() => trend.evaluate((chart, prefix) => {
      const labels = Array.from(chart.querySelectorAll(`.${prefix}__axis > span`));
      const lines = Array.from(chart.querySelectorAll(`.${prefix}__grid`));
      const readings = labels.map(label => ({
        value: Number(label.textContent?.replaceAll(",", "")),
        y: label.getBoundingClientRect().top,
      }));
      return readings.length >= 2 && readings.length === lines.length && readings.every((tick, index) => {
        const line = lines[index].getBoundingClientRect();
        const previous = readings[index - 1];
        return Math.abs(tick.y - line.top) < 2 && (!previous || tick.value > previous.value && tick.y < previous.y);
      });
    }, trendClass)).toBe(true);
    if (width === 390) {
      await page.getByRole("combobox", { name: "查看余额明细日期" }).click();
      await page.getByRole("option", { name: "2026-12-22 · 余额校准" }).click();
    } else {
      await balanceChart.press("Home");
      await balanceChart.press("Enter");
    }
    const balanceDetail = page.getByRole("dialog", { name: "2026-12-22 账户明细" });
    await expect(balanceDetail).toContainText("2,000.00");
    const historical = page.waitForRequest(req => new URL(req.url()).searchParams.get("occurred_to") === "2026-12-22");
    await balanceDetail.getByRole("button", { name: /2,000.00/ }).click();
    expect(new URL((await historical).url()).searchParams.get("pool_id")).toBe("1");
    await page.getByRole("button", { name: "返回总览" }).click();
    for (const [button, endpoint, expected] of [
      ["查看投资款荷包账户明细", "cashflows", { pool_id: "1", occurred_to: "2026-12-23", balance_flows: "true" }],
      [/^流入/, "cashflows", { occurred_from: "2026-12-16", occurred_to: "2026-12-23", direction: "IN", exclude_transfers: "true" }],
      [/^流出/, "cashflows", { occurred_from: "2026-12-16", occurred_to: "2026-12-23", direction: "OUT", exclude_transfers: "true" }],
      ["流入 12.00 元", "cashflows", { occurred_from: "2026-12-21", occurred_to: "2026-12-21", direction: "IN", exclude_transfers: "true" }],
      ["流出 12.00 元", "cashflows", { occurred_from: "2026-12-21", occurred_to: "2026-12-21", direction: "OUT", exclude_transfers: "true" }],
      ["累计待核销对账差异", "reconciliations/page", { pending_as_of: "2026-12-23" }],
    ] as const) {
      if (typeof button === "string" && button.endsWith(" 元")) {
        await page.getByRole("button", { name: "2026-12-21 收支" }).click();
      }
      const request = page.waitForRequest(req => new URL(req.url()).pathname === "/api/" + endpoint);
      const buttonScope = button instanceof RegExp ? page.getByRole("region", { name: "本期资金变化" }) : page;
      await buttonScope.getByRole("button", { name: button }).first().click();
      const params = new URL((await request).url()).searchParams;
      for (const [key, value] of Object.entries(expected)) expect(params.get(key)).toBe(value);
      if ("pool_id" in expected) expect(params.has("occurred_from")).toBe(false);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(endpoint === "cashflows" ? "资金明细" : "对账");
      if ("exclude_transfers" in expected) {
        const panel = page.getByRole("tabpanel", { name: "资金明细" });
        if (width === 390) await panel.getByRole("button", { name: /^筛选/ }).click();
        await panel.getByRole("combobox", { name: "流水资金账户" }).click();
        const filtered = page.waitForRequest(r => {
          const q = new URL(r.url()).searchParams;
          return r.url().includes("/api/cashflows?") && q.get("pool_id") === "1" && Object.entries(expected).every(([k,v]) => q.get(k) === v);
        });
        await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "投资款荷包" }).click();
        await filtered;
        if (width === 390) await panel.getByRole("button", { name: /^筛选/ }).click();
        await expect(panel.getByRole("button", { name: "移除资金账户：投资款荷包" })).toBeVisible();
      }
      if (endpoint === "cashflows") {
        await expect(page.getByText("可见流水支出合计", { exact: true })).toBeVisible();
        if (width === 390) {
          const scopeUrl = page.url();
          await page.getByRole("link", { name: "HS0011" }).click();
          await page.getByRole("button", { name: "返回资金明细" }).click();
          await expect(page).toHaveURL(scopeUrl);
          await expect(page.getByRole("link", { name: "HS0011" })).toBeVisible();
          await expect(page.locator(".finance-detail-context")).toContainText("pool_id" in expected ? "投资款荷包" : "不含内部划转");
        }
      }
      await page.getByRole("button", { name: "返回总览" }).click();
    }
    emptyBalance = true;
    await page.reload();
    await page.locator(".ant-segmented-item-label").getByText("可用余额", { exact: true }).click();
    const empty = page.getByText("当前业务期间暂无余额数据");
    await expect(empty).toBeVisible();
    await expect(page.getByRole("combobox", { name: "余额趋势账户" })).toBeVisible();
    await expect(empty).toHaveClass(width === 390 ? "h5-period-empty" : "muted");
    emptyBalance = false;
  }
});

test("押金剩余占用和对账全量状态筛选支持桌面与手机", {
  tag: ["@mock-ui", "@v-finance-deposits", "@v-finance-reconciliation"],
}, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  await page.route(/\/api\/cashflows\?/, route => route.fulfill({ json: { total: 1, items: [{
    flow_no: "SR00321", pool_id: 1, amount: "60.00", direction: "IN", category: "DEPOSIT_RELEASE", occurred_on: "2026-12-20",
  }] } }));
  let emptyAging = false;
  const deposit = { id: 1, pool_id: 1, paid_on: "2026-12-18", expected_release_on: "2020-01-01", action_history: [{
    flow_no: "SR00321", action: "RETURN", amount: "60.00", occurred_on: "2026-12-20", operator_user_ids: [],
  }], ledger_type: "BUSINESS", counterparty_id: 1, counterparty_no: "HZ00101",
    paid_amount: "100.00", returned_amount: "60.00", lost_amount: "0.00", remaining_amount: "40.00", status: "PAID" };
  await page.route(/\/api\/deposits\/page(?:\?|$)/, route => {
    const onlyHeld = new URL(route.request().url()).searchParams.has("outstanding_only");
    const items = onlyHeld ? [{ ...deposit, held_as_of_today: "40.00" }] : [deposit, { ...deposit, id: 2,
      counterparty_no: "HZ00102", customer_name: "押金客户乙", expected_release_on: null, returned_amount: "100.00", remaining_amount: "0.00", status: "RELEASED" }];
    return route.fulfill({ json: { items, total: items.length, totals: { paid: "200.00", held: "40.00", returned: "160.00", lost: "0.00", matched_held: onlyHeld ? "40.00" : null, aging: [{ age: 0, count: emptyAging ? 0 : 1, held: emptyAging ? "0.00" : "40.00" }, { age: 3, count: 0, held: "0.00" }] } } });
  });
  const totals = { matched: 21, open: 12, resolved: 3, calibrated: 1 };
  await page.route(/\/api\/reconciliations\/page(?:\?|$)/, route => {
    const q = new URL(route.request().url()).searchParams;
    const state = (q.has("age") ? "open" : q.get("state")) as keyof typeof totals | null;
    const items = (state ? [state] : Object.keys(totals)).map((kind, i) => ({
      id: i + 1, pool_id: 1, account_label: "记录-" + kind, reconciled_on: "2026-12-20", system_balance: "100",
      statement_balance: "95", difference: "-5", status: kind === "open" ? "OPEN" : "RESOLVED",
      auto_matched: kind === "matched", adjust_balance: kind === "calibrated",
    }));
    const scoped = new URL(route.request().url()).searchParams.get("pool_id") === "2";
    return route.fulfill({ json: { totals: scoped ? { ...totals, open: 1 } : totals, open_difference: scoped ? "5.00" : "60.00", aging: [{ age: 2, count: emptyAging ? 0 : scoped ? 1 : 12, amount: emptyAging ? "0.00" : scoped ? "5.00" : "60.00" }], items, total: state ? (scoped && state === "open" ? 1 : totals[state]) : 37, limit: 10, offset: 0 } });
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/funds?tab=deposits");
    await page.reload();
    await expect(page.getByText("HZ00102", { exact: true })).toBeVisible();
    const chart = page.getByRole("region", { name: "押金账龄" });
    await expect(chart.getByRole("button")).toHaveCount(1);
    await expect(chart.getByRole("button")).toHaveCSS("display", "grid");
    await expect(chart.getByText("61 天以上")).toHaveCount(0);
    const records = page.locator(".finance-deposit-records");
    if (width === 390) {
      const first = records.locator(".h5-record__summary").filter({ hasText: "HZ00101" });
      const second = records.locator(".h5-record__summary").filter({ hasText: "HZ00102" });
      await expect(first.locator('[data-field-key="counterparty"]')).toHaveCSS("text-align", "start");
      await expect(first.locator('[data-field-key="remaining"]')).toHaveCSS("text-align", "end");
      await expect(first.locator('[data-field-key="status"]')).toHaveCSS("text-align", "end");
      await expect(first.locator('[data-field-key="customer"]')).toBeHidden();
      await expect(first.locator('[data-field-key="paid_amount"]')).toHaveCount(0);
      await expect(first.getByText("2020-01-01 · 已逾期")).toBeVisible();
      await expect(second.getByText("押金客户乙")).toBeVisible();
      await expect(second.locator('[data-field-key="expected_release_on"]')).toBeHidden();
      const row = records.locator(".h5-record").filter({ hasText: "HZ00101" });
      await row.locator(".h5-record__toggle").click();
      await expect(row.getByText("实缴金额")).toBeVisible();
      await row.locator(".h5-record__toggle").click();
    } else {
      await expect(records.getByRole("columnheader", { name: "占用金额" })).toBeVisible();
      await expect(records.getByText("押金客户乙")).toBeVisible();
    }
    const held = page.waitForRequest(r => r.url().includes("outstanding_only=true"));
    await page.getByRole("button", { name: /剩余占用/ }).click();
    await held;
    await expect(page.getByText("仍有占用 · 截至今天")).toBeVisible();
    await expect(page.getByText("HZ00101", { exact: true })).toBeVisible();
    await expect(page.getByText("HZ00102", { exact: true })).toHaveCount(0);
    const sorted = page.waitForRequest(r => r.url().includes("by_amount=true"));
    await page.getByLabel("在押记录排序").selectOption("amount");
    await sorted;
    const due = page.waitForRequest(r => r.url().includes("due=overdue"));
    await page.getByLabel("预计退回日").selectOption("overdue");
    await due;
    await expect(page.getByText("2020-01-01 · 已逾期")).toBeVisible();
    const ageRequest = page.waitForRequest(r => new URL(r.url()).searchParams.get("age") === "0");
    await page.getByRole("region", { name: "押金账龄" }).getByRole("button", { name: /0–7 天.*40.00.*1 笔/ }).click();
    await ageRequest;
    const aging = page.getByRole("dialog", { name: "0–7 天押金明细" });
    await expect(aging).toContainText("40.00");
    await expect(aging).toContainText("HZ00101");
    await aging.getByRole("button", { name: "返回押金页" }).click();
    await expect(page.getByLabel("预计退回日")).toHaveValue("overdue");
    await expect(page.getByLabel("在押记录排序")).toHaveValue("amount");
    if (width === 390) await page.locator(".finance-deposit-records .h5-record__toggle").first().click();
    await page.getByRole("button", { name: "SR00321" }).click();
    const detail = page.getByRole("dialog", { name: "流水详情" });
    await expect(detail).toContainText("60.00");
    await detail.getByRole("button", { name: "返回原记录" }).click();
    await expect(page.getByLabel("预计退回日")).toHaveValue("overdue");
    await page.getByRole("button", { name: "查看全部押金" }).click();
    await page.getByRole("tab", { name: "对账", exact: true }).click();
    for (const [state, label] of [["matched", "已对平"], ["open", "未核销"], ["resolved", "已核销"], ["calibrated", "已校准"]] as const) {
      const selected = page.waitForRequest(r => r.url().includes("state=" + state));
      await page.getByRole("button", { name: new RegExp(label + ".*" + totals[state]) }).click();
      await selected;
      await expect(page.getByText("当前筛选：" + label)).toBeVisible();
      await expect(page.locator(".reconciliation-panel").getByText("（记录-" + state + "）", { exact: false })).toBeVisible();
    }
    await page.getByRole("button", { name: "查看全部状态" }).click();
    await expect(page.getByText(/当前筛选：/)).toHaveCount(0);
    const summary = page.getByLabel("当前范围未核销摘要");
    await expect(summary).toContainText("60.00");
    await page.locator(".account-check-panel .ant-collapse-header").filter({ hasText: "利润荷包" }).click();
    await page.getByRole("button", { name: "查看此账户对账记录" }).click();
    await expect(summary).toContainText("未核销 1 笔");
    await summary.getByRole("button", { name: /5.00/ }).click();
    await expect(page.getByText("当前筛选：未核销")).toBeVisible();
    const aged = page.waitForRequest(req => new URL(req.url()).searchParams.get("age") === "2");
    const checkBucket = page.getByRole("region", { name: "未核销差异账龄" })
      .getByRole("button", { name: /31–60 天.*5.00.*1 笔/ });
    await expect(checkBucket).toHaveCSS("display", "grid");
    await checkBucket.click();
    const params = new URL((await aged).url()).searchParams;
    expect(params.get("pool_id")).toBe("2");
    expect(params.has("start") && params.has("end")).toBe(true);
    const checkAgingDialog = page.getByRole("dialog", { name: "31–60 天未核销记录" });
    await expect(checkAgingDialog).toContainText("5.00");
    await expect(checkAgingDialog).toContainText("记录-open");
    await checkAgingDialog.getByRole("button", { name: "返回对账" }).click();
    await expect(page.getByText("当前筛选：未核销")).toBeVisible();
    await expect(summary).toContainText("未核销 1 笔");
    emptyAging = true;
    await page.reload();
    await page.getByRole("tab", { name: "对账", exact: true }).click();
    const emptyChecks = page.getByRole("region", { name: "未核销差异账龄" });
    await expect(emptyChecks).toBeVisible();
    if (width === 390) await expect(emptyChecks).toHaveText("暂无未核销差异");
    else await expect(emptyChecks.getByRole("button")).toBeDisabled();
    await page.getByRole("tab", { name: "押金", exact: true }).click();
    const emptyDeposits = page.getByRole("region", { name: "押金账龄" });
    await expect(emptyDeposits).toBeVisible();
    await expect(emptyDeposits).toContainText("暂无在押记录");
    await expect(emptyDeposits.getByRole("button")).toHaveCount(0);
    emptyAging = false;
  }
});

test("异常划转和工资两笔流水可查看并返回原账户及期次", {
  tag: ["@mock-ui", "@v-finance-reconciliation", "@v-finance-payroll"],
}, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  const checks = panels["reconciliations/internal-check"];
  await page.route("**/api/reconciliations/internal-check*", route => route.fulfill({ json: {
    ...checks, items: checks.items.map((row, index) => index === 1 ? { ...row, matched: false, invalid_transfer_flows: ["ZC00762"] } : row),
  } }));
  const salary = panels["payroll/periods/2026-11-16"];
  await page.route("**/api/payroll/periods/*", route => route.fulfill({ json: { ...salary, items: [{
    user_id: 1, user_name: "工资核对员工", status: "PAID", locked_at: "2026-12-14", profit: "200.00", bonus: "0.00",
    deduction: "10.00", carry: "0.00", gross: "200.00", result: "190.00", payable: "190.00", next_carry: "0.00",
    paid: "190.00", remaining: "0.00", pending_orders: [], orders: [], items: [],
    payments: [{ id: 10, cashflow_id: 20, flow_no: "ZC00763", deduction_flow_no: "SR00764", deduction_amount: "10.00",
      gross_amount: "200.00", pool_id: 1, occurred_on: "2026-12-14", amount: "190.00", operator: "登记人", voided_at: null }],
  }] } }));
  const amounts: Record<string, string> = { ZC00762: "83.50", ZC00763: "200.00", SR00764: "10.00" };
  await page.route(/\/api\/cashflows\?/, route => {
    const params = new URL(route.request().url()).searchParams;
    const number = params.get("flow_no")!;
    const row = { id: 20, flow_no: number, pool_id: number === "ZC00762" ? 2 : 1, occurred_on: "2026-12-14",
      category: number === "ZC00762" ? "TRANSFER" : "工资", direction: number.startsWith("SR") ? "IN" : "OUT", amount: amounts[number] };
    return route.fulfill({ json: { items: [row], total: 1 } });
  });
  const inspect = async (number: string) => {
    const link = page.getByRole("button", { name: number, exact: true });
    await link.click();
    const dialog = page.getByRole("dialog", { name: "流水详情" });
    await expect(dialog).toContainText(number);
    await expect(dialog).toContainText(amounts[number]);
    await dialog.getByRole("button", { name: "返回原记录" }).click();
    await expect(dialog).toBeHidden();
    await expect(link).toBeVisible();
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/funds?tab=reconciliations");
    await page.reload();
    const account = page.locator(".account-check-panel .ant-collapse-header").filter({ hasText: "利润荷包" });
    await account.click();
    await inspect("ZC00762");
    const scoped = page.waitForRequest(r => r.url().includes("reconciliations/page") && r.url().includes("pool_id=2"));
    await page.getByRole("button", { name: "查看此账户对账记录" }).click();
    const params = new URL((await scoped).url()).searchParams;
    expect(params.get("start")).toBe(checks.start);
    expect(params.get("end")).toBe(checks.as_of);
    await expect(account).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("tab", { name: "工资发放" }).click();
    const panel = page.getByRole("tabpanel", { name: "工资发放" });
    const row = panel.locator(width === 390 ? ".h5-record" : "tr.ant-table-row").filter({ hasText: "工资核对员工" }).first();
    await row.locator(width === 390 ? ".h5-record__toggle" : ".ant-table-row-expand-icon").click();
    await inspect("ZC00763");
    await inspect("SR00764");
    await expect(panel.locator(".payroll-period")).toHaveText("2026-11-16 至 2026-12-15");
  }
});

test("工作室科目对比按业务期间打开对应流水", { tag: ["@mock-ui", "@v-finance-studio"] }, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  const current = { from_date: "2026-02-28", to_date: "2026-03-30" };
  const previous = { from_date: "2026-01-31", to_date: "2026-02-27" };
  await page.route("**/api/cashflows/studio-comparison", route => route.fulfill({ json: {
    current, previous, items: [{ category: "房租", direction: "OUT", current: "120.00", previous: "90.00", change: "30.00" }],
  } }));
  await page.route("**/api/cashflows/studio-summary?*", route => {
    const q = new URL(route.request().url()).searchParams;
    if (!q.has("effective_direction")) return route.fallback();
    const items = [current, previous].map((period, i) => ({
      id: i + 1, flow_no: i ? "ZC00771" : "ZC00772", occurred_on: period.from_date, amount: i ? "90.00" : "120.00",
      pool_id: 1, category: "房租", direction: "OUT", source_type: "MANUAL",
    })).filter(row => row.occurred_on >= q.get("occurred_from")! && row.occurred_on <= q.get("occurred_to")!);
    if (items.length === 2) {
      const base = items[0];
      for (let i = 0; i < 10; i++) items.push({ ...base, id: 10 + i, flow_no: "ZC0800" + i,
        amount: "1.00", source_type: i % 2 ? "REVERSAL" : "MANUAL" });
    }
    const offset = Number(q.get("offset") || 0);
    return route.fulfill({ json: { count: items.length, items: items.slice(offset, offset + Number(q.get("limit"))) } });
  });
  await page.route(/\/api\/cashflows\?/, route => {
    const number = new URL(route.request().url()).searchParams.get("flow_no");
    if (!number) return route.fallback();
    return route.fulfill({ json: { total: 1, items: [{ flow_no: number, pool_id: 1, amount: "120.00", direction: "OUT", note: "房租凭据核对", operator: "小林" }] } });
  });
  const browser = await context.newCDPSession(page);
  for (const [width, height, touch, theme] of [[1440, 900, false, "light"], [641, 900, false, "light"],
    [640, 900, false, "black"], [390, 844, true, "black"], [360, 800, true, "light"], [844, 390, true, "light"]] as const) {
    await browser.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
    await page.setViewportSize({ width, height });
    await page.goto("/#/funds?tab=studio-operations");
    await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
    await page.reload();
    await page.getByRole("tab", { name: "工作室运营", exact: true }).click();
    const panel = page.locator(".studio-comparison");
    await expect(panel).toContainText("本期 2026-02-28 至 2026-03-30");
    expect(await panel.evaluate(el => Math.round(el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom))).toBeGreaterThanOrEqual(16);
    if (width === 390 || width === 1440) {
      const chart = panel.getByRole("region", { name: "科目收支对比图" });
      await chart.getByRole("button", { name: "收入", exact: true }).click();
      await expect(chart.getByText("两个业务期间暂无收入科目")).toBeVisible();
      await expect(chart.locator(".h5-period-empty")).toHaveCount(width === 390 ? 1 : 0);
      await chart.getByRole("button", { name: "支出", exact: true }).click();
      await expect(chart.getByText("房租", { exact: true })).toBeVisible();
    }
    for (const metric of ["本期", "上期", "差额"]) {
      const button = panel.getByRole("button", { name: (metric === "差额" ? "" : "图表 · ") + "房租 · 支出 · " + metric, exact: true });
      await expect(button).toBeVisible();
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(36);
      const request = page.waitForRequest(r => r.url().includes("effective_direction="));
      if (touch) {
        await button.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
        const box = (await button.boundingBox())!;
        await browser.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
        await browser.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else await button.click();
      const q = new URL((await request).url()).searchParams;
      expect([q.get("category"), q.get("effective_direction"), q.get("occurred_from"), q.get("occurred_to")]).toEqual(
        ["房租", "OUT", metric === "本期" ? current.from_date : previous.from_date, metric === "上期" ? previous.to_date : current.to_date]);
      const dialog = page.getByRole("dialog");
      for (const [number, present] of [["ZC00772", metric !== "上期"], ["ZC00771", metric !== "本期"]] as const) {
        if (present) await expect(dialog).toContainText(number);
        else await expect(dialog).not.toContainText(number);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      if (metric === "差额") {
        await expect(dialog.getByText("本期小计", { exact: false }).first()).toContainText("120.00");
        await dialog.locator(".ant-pagination-next").click();
        await expect(dialog.getByText("本期小计", { exact: false }).first()).toContainText("30.00");
        await dialog.getByRole("button", { name: "ZC08008" }).click();
        await expect(page.getByRole("dialog", { name: "流水详情" })).toContainText("房租凭据核对");
        await page.getByRole("button", { name: "返回原记录" }).click();
        await expect(dialog.getByRole("button", { name: "ZC08008" })).toBeVisible();
      }
      await dialog.getByRole("button", { name: "返回科目对比" }).click();
      await expect(dialog).toBeHidden();
    }
  }
});

test.describe("资金构成明细", () => {
  test.use({ hasTouch: true });
  test("总览在途和分期占用在桌面与触屏显示每单金额及合计", { tag: ["@mock-ui", "@v-finance-overview"] }, async ({ page, context }, info) => {
    await installUiMock({ context }, info);
    await page.route("**/api/finance/overview", route => route.fulfill({ json: {
      ...workspace["finance/overview"], in_transit_cost: "123.45", installment_occupied: "500.00", deposit_held: "123.45",
      items: workspace["finance/overview"].items.map(row => ({ ...row, deposit_held: row.pool_id === 1 ? "23.45" : "100.00" })),
    } }));
    await page.route("**/api/deposits/page*", route => {
      const pool = new URL(route.request().url()).searchParams.get("pool_id");
      const items = ["23.45", "100.00"].map((amount, i) => ({ id: i + 1, pool_id: i + 1, ledger_type: "BUSINESS", paid_amount: amount,
        remaining_amount: amount, held_as_of_today: amount, returned_amount: "0.00", lost_amount: "0.00", status: "PAID", counterparty_no: "HZ0000" + (i + 1) }))
        .filter(row => !pool || row.pool_id === Number(pool));
      const amount = pool ? "23.45" : "123.45";
      return route.fulfill({ json: { items, total: items.length, limit: 10, offset: 0,
        totals: { held: amount, matched_held: amount, paid: amount, returned: "0", lost: "0" } } });
    });
    await page.route("**/api/finance/overview/occupied-orders?*", route => {
      const transit = new URL(route.request().url()).searchParams.get("kind") === "transit";
      return route.fulfill({ json: transit
        ? { items: [...Array.from({ length: 10 }, (_, i) => ({
          order_id: 100 + i, order_no: "HS0" + (100 + i), amount: i % 2 ? "-1.00" : "1.00",
        })), { order_id: 20, order_no: "HS0020", amount: "125.00" }, { order_id: 49, order_no: "DG0049", amount: "-1.55" }], total_amount: "123.45" }
        : { items: [{ order_id: 31, order_no: "TH0031", amount: "500.00" }], total_amount: "500.00" } });
    });
    await page.route("**/api/orders/20/execution-detail*", route => route.fulfill({ json: {
      account: { id: 20, source_order_id: 20, game_account: "占用验收账号" },
      orders: [{ order_id: 20, order_no: "HS0020", order_type: "HS", active_consignments: [], events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, parties: [], extras: [], execution_rows: [] },
    } }));
    const client = await context.newCDPSession(page);
    for (const [width, height, touch] of [[1440, 900, false], [641, 900, false], [640, 900, false],
      [390, 844, true], [844, 390, true]] as const) {
      await client.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
      await page.setViewportSize({ width, height });
      await page.goto("/#/funds");
      await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), touch ? "black" : "light");
      await page.reload();
      const drill = page.getByRole("button", { name: /押金占用/ }).filter({ has: page.locator(".ui-money") }).first();
      await expect(drill).toContainText("123.45");
      await drill.click();
      await expect(page.getByText("当前明细合计")).toContainText("123.45");
      await page.getByRole("button", { name: "返回总览" }).click();
      await expect(page.locator(".funds-overview, .h5-overview-list").getByText("投资款荷包", { exact: true }).first()).toBeVisible();
      const account = page.getByRole("button", { name: "查看投资款荷包押金占用" });
      if (!await account.isVisible() && await page.locator(".h5-overview-list .h5-record__toggle").count()) {
        await page.locator(".h5-overview-list .h5-record__toggle").first().click();
      }
      await expect(account).toContainText("23.45");
      await account.click();
      await expect(page.getByText("HZ00001", { exact: true })).toBeVisible();
      await expect(page.getByText("HZ00002", { exact: true })).toHaveCount(0);
      await expect(page.getByText("当前明细合计")).toContainText("23.45");
      await page.getByRole("button", { name: "返回总览" }).click();
      for (const [label, total, order] of [["在途成本", "123.45", "HS0020"], ["分期资金占用", "500.00", "TH0031"]]) {
        const entry = page.getByRole("button", { name: new RegExp(label) }).filter({ has: page.locator(".ui-money") }).first();
        await expect(entry).toBeVisible();
        await expect(entry).toContainText(total);
        await entry.scrollIntoViewIfNeeded();
        const box = (await entry.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(36);
        if (touch) await entry.tap();
        else await entry.click();
        const dialog = page.getByRole("dialog", { name: label + "明细" });
        if (label === "在途成本") await dialog.locator(".ant-pagination-next").click();
        await expect(dialog).toContainText(order);
        await expect(dialog.locator("p")).toContainText(total);
        if (label === "在途成本") {
          await dialog.getByRole("button", { name: order }).click();
          const detail = page.getByRole("dialog", { name: "订单详情" });
          await expect(detail).toContainText("占用验收账号");
          await detail.locator(".ant-modal-close").click();
          await expect(dialog).toContainText("DG0049");
          await expect(dialog).toContainText("-1.55");
        }
        expect(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
        await dialog.getByRole("button", { name: "返回总览" }).click();
        await expect(dialog).toBeHidden();
      }
    }
  });
});

test.describe("工资待发员工", () => {
  test.use({ hasTouch: true });
  test("按剩余金额查看未发完员工并返回原工资期次", { tag: ["@mock-ui", "@v-finance-payroll"] }, async ({ page, context }, info) => {
    await installUiMock({ context }, info);
    const period = panels["payroll/periods/2026-11-16"];
    const people = [
      { user_name: "尚未发放员工", status: "UNPAID", paid: "0.00", remaining: "100.00" },
      { user_name: "部分发放员工", status: "PARTIAL", paid: "99.99", remaining: "0.01" },
      { user_name: "全部发完员工", status: "PAID", paid: "100.00", remaining: "0.00" },
    ];
    let settled = false;
    await page.route("**/api/payroll/periods/*", route => route.fulfill({ json: { ...period,
      summary: { ...period.summary, payable: "300.00", paid: settled ? "300.00" : "199.99", remaining: settled ? "0.00" : "100.01" },
      items: people.map((person, i) => ({ user_id: i + 11, profit: "100.00", bonus: "0.00", deduction: "0.00", carry: "0.00",
        gross: "100.00", result: "100.00", next_carry: "0.00", payable: "100.00", locked_at: "2026-12-14",
        pending_orders: [], items: [], orders: [], payments: [], ...person, ...(settled && { remaining: "0.00", paid: "100.00", status: "PAID" }) })),
    } }));
    const client = await context.newCDPSession(page);
    for (const [width, height, touch] of [[1440, 900, false], [641, 900, false], [640, 900, false], [390, 844, true], [844, 390, true]] as const) {
      await client.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
      await page.setViewportSize({ width, height });
      await page.goto("/#/funds");
      await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), touch ? "black" : "light");
      await page.reload();
      await page.getByRole("tab", { name: "工资发放" }).click();
      const panel = page.getByRole("tabpanel", { name: "工资发放" });
      const trigger = panel.locator(".ui-stat[role=button]").filter({ hasText: "待发" });
      await expect(trigger).toContainText("100.01");
      if (touch) await trigger.tap(); else await trigger.click();
      await expect(panel.getByText("待发员工 · 2 人")).toBeVisible();
      await expect(panel.getByText("尚未发放员工", { exact: true })).toBeVisible();
      await expect(panel.getByText("部分发放员工", { exact: true })).toBeVisible();
      await expect(panel.getByText("全部发完员工", { exact: true })).toHaveCount(0);
      const record = panel.locator(".h5-record, tr.ant-table-row").filter({ hasText: "尚未发放员工" }).last();
      await record.locator(width <= 640 || touch ? ".h5-record__toggle" : ".ant-table-row-expand-icon").click();
      await expect(panel.getByText("本期暂无工资明细", { exact: true })).toBeVisible();
      await expect(panel.getByText("暂无记录", { exact: true })).toHaveCount(0);
      const back = panel.getByRole("button", { name: "返回本期工资明细" });
      expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(36);
      if (touch) await back.tap(); else await back.click();
      await expect(panel.getByText("全部发完员工", { exact: true })).toBeVisible();
      await expect(panel.locator(".payroll-period")).toHaveText("2026-11-16 至 2026-12-15");
    }
    settled = true;
    await page.reload();
    await page.getByRole("tab", { name: "工资发放" }).click();
    await page.locator(".ui-stat[role=button]").filter({ hasText: "待发" }).click();
    await expect(page.getByText("该工资期次没有待发余额")).toBeVisible();
  });
});

test.describe("资金明细筛选摘要", () => {
  test.use({ hasTouch: true });
  test("收起筛选后可单独移除条件并恢复配置业务期", { tag: ["@mock-ui", "@v-finance-cashflow"] }, async ({ page, context }, info) => {
    await installUiMock({ context }, info);
    await page.clock.setFixedTime(new Date("2026-03-05T12:00:00Z"));
    await page.route("**/api/option-sets/BUSINESS_PERIOD", route => route.fulfill({ json: {
      code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "31" }],
    } }));
    await page.route(/\/api\/cashflows(?:\?|$)/, route => {
      const q = new URL(route.request().url()).searchParams;
      const current = q.get("occurred_from") === "2026-02-28" && q.get("occurred_to") === "2026-03-30"
        && !q.has("keyword") && !q.has("direction") && q.get("offset") === "0";
      const items = current ? [{ id: 71, flow_no: "SR00871", occurred_on: "2026-03-01", pool_id: 1,
        direction: "IN", category: "OTHER", amount: "1.00", ledger_type: "BUSINESS" }] : [];
      return route.fulfill({ json: { items, total: items.length, total_in: current ? "1.00" : "0.00",
        total_out: "0.00", count_in: items.length, count_out: 0 } });
    });
    const client = await context.newCDPSession(page);
    for (const [width, height, touch] of [[1440, 900, false], [641, 900, false], [640, 900, false], [390, 844, true], [844, 390, true]] as const) {
      await client.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
      await page.setViewportSize({ width, height });
      await page.goto("/#/funds");
      await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), touch ? "black" : "light");
      await page.reload();
      await page.getByRole("tab", { name: "资金明细" }).click();
      const panel = page.getByRole("tabpanel", { name: "资金明细" });
      const summary = panel.getByRole("group", { name: "当前筛选条件" });
      const toggle = panel.getByRole("button", { name: /^筛选/ });
      const current = panel.getByRole("button", { name: "本期", exact: true });
      const all = panel.getByRole("button", { name: "全部", exact: true });
      const direction = panel.getByRole("combobox", { name: "流水方向" });
      const search = panel.getByRole("searchbox", { name: "流水搜索" });
      const searchBox = (await search.boundingBox())!;
      const filterBox = (await toggle.boundingBox())!;
      const mobile = width <= 640 || touch;
      expect(filterBox.x - (searchBox.x + searchBox.width)).toBeGreaterThan(0);
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      if (mobile) {
        await expect(current).toBeHidden();
        await expect(all).toBeHidden();
      } else {
        const periodBox = (await current.boundingBox())!;
        expect(periodBox.x - (filterBox.x + filterBox.width)).toBeGreaterThan(0);
      }
      await expect(direction).toBeHidden();
      await expect(panel.getByPlaceholder("开始日期")).toBeHidden();
      await toggle.click();
      await expect(current).toBeVisible();
      await expect(all).toBeVisible();
      await panel.getByRole("button", { name: "上期", exact: true }).click();
      await expect(panel.getByPlaceholder("开始日期")).toHaveValue("2026-01-31");
      await panel.getByRole("combobox", { name: "流水方向" }).click();
      await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "收入" }).click();
      await toggle.click();
      const keyword = "资金核对".repeat(8);
      await panel.getByRole("searchbox", { name: "流水搜索" }).fill(keyword);
      await expect(summary).toContainText("2026-01-31 至 2026-02-27");
      await expect(summary).toContainText(keyword);
      const remove = summary.getByRole("button", { name: "移除收支：收入" });
      await expect(remove).toBeVisible();
      expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(36);
      const query = (validate: (q: URLSearchParams) => boolean) => page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === "/api/cashflows" && validate(url.searchParams);
      });
      const cleared = query(q => !q.has("direction") && q.get("keyword") === keyword && q.get("occurred_from") === "2026-01-31");
      if (touch) await remove.tap(); else await remove.click();
      await cleared;
      expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await summary.getByRole("button", { name: "恢复本期" }).click();
      await expect(panel.locator('tr[data-row-key="71"]')).toBeVisible();
      await expect(summary.getByRole("button", { name: /^移除/ })).toHaveCount(1);
      await expect(summary).toContainText("2026-02-28 至 2026-03-30");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      if (mobile) await toggle.click();
      await all.click();
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await expect(summary).toContainText("全部时间");
      await expect(panel.locator('tr[data-row-key="71"]')).toBeHidden();
      await current.click();
      await expect(current).toHaveAttribute("aria-pressed", "true");
      await expect(panel.locator('tr[data-row-key="71"]')).toBeVisible();

      await page.getByRole("tab", { name: "工作室运营", exact: true }).click();
      const studio = page.locator(".studio-expense-shell");
      const studioToggle = studio.getByRole("button", { name: /^筛选/ });
      const studioCurrent = studio.getByRole("button", { name: "本期", exact: true });
      const studioAll = studio.getByRole("button", { name: "全部", exact: true });
      const category = studio.getByRole("combobox", { name: "工作室收支科目" });
      await expect(studioToggle).toHaveAttribute("aria-expanded", "false");
      await expect(category).toBeHidden();
      await expect(studio.getByPlaceholder("开始日期")).toBeHidden();
      if (mobile) {
        await expect(studioCurrent).toBeHidden();
        await expect(studioAll).toBeHidden();
      }
      await studioToggle.click();
      await studioAll.click();
      await expect(studioAll).toHaveAttribute("aria-pressed", "true");
      await studioCurrent.click();
      await expect(studioCurrent).toHaveAttribute("aria-pressed", "true");
      await expect(category).toBeVisible();
      await expect(studio.getByPlaceholder("开始日期")).toHaveValue("2026-02-28");
      if (mobile) {
        const range = studio.locator(".ui-filter-bar--period-flex > .ui-toolbar-period")
          .filter({ has: page.getByPlaceholder("开始日期") });
        await expect(range).toHaveCSS("flex-basis", "100%");
      }
      await studioToggle.click();
      await expect(category).toBeHidden();
      if (mobile) {
        await expect(studioCurrent).toBeHidden();
        await expect(studioAll).toBeHidden();
      } else {
        await expect(studioCurrent).toBeVisible();
        await expect(studioAll).toBeVisible();
      }
    }
  });
});

test("游客模拟账本在桌面和手机按到期日与对账期间筛选", {
  tag: ["@mock-ui", "@v-finance-deposits", "@v-finance-reconciliation"],
}, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  const { createServer } = await import("vite");
  const loader = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  const { createGuestAdapter } = await loader.ssrLoadModule("/src/shared/api/guest/adapter.ts")
    .finally(() => loader.close());
  const { default: axios } = await import("axios");
  const api = axios.create({ adapter: createGuestAdapter([]) });
  const today = new Date().toLocaleDateString("sv-SE");
  await api.post("/deposits", { amount: "26.40", expected_release_on: today });
  await api.post("/deposits", { amount: "18.61" });
  const { data: current } = await api.post("/reconciliations", { statement_balance: "0", reconciled_on: today });
  await api.post("/reconciliations", { statement_balance: "7", reconciled_on: "2020-01-01" });
  await page.route(/\/api\/(deposits\/page|reconciliations\/(page|internal-check))\b/, async route => {
    const url = new URL(route.request().url());
    const { data } = await api.get(url.pathname.slice(4), { params: Object.fromEntries(url.searchParams) });
    await route.fulfill({ json: data });
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/funds?tab=deposits");
    await page.reload();
    await page.getByRole("button", { name: /剩余占用/ }).click();
    const sum = page.getByText("当前明细合计");
    await expect(sum).toContainText("45.01");
    await page.getByLabel("预计退回日").selectOption("today");
    await expect(sum).toContainText("26.40");
    await page.getByLabel("预计退回日").selectOption("missing");
    await expect(sum).toContainText("18.61");
    await page.getByRole("tab", { name: "对账", exact: true }).click();
    await page.locator(".account-check-panel .ant-collapse-header").filter({ hasText: "模拟资金账户" }).click();
    await page.getByRole("button", { name: "查看此账户对账记录" }).click();
    const summary = page.getByLabel("当前范围未核销摘要");
    await expect(summary).toContainText("未核销 1 笔");
    expect((await summary.innerText()).replaceAll(",", "")).toContain(current.difference.replace(/^-/, ""));
    await summary.getByRole("button").click();
    await expect(page.getByText("当前筛选：未核销")).toBeVisible();
  }
});

test("两端从划转两侧互查流水并查看分开的对账原因和历史原文", {
  tag: ["@mock-ui", "@v-finance-cashflow", "@v-finance-reconciliation"],
}, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  const legs = ["ZC00941", "SR00942"].map((flow_no, i) => ({
    id: i + 1, flow_no, pool_id: i + 1, pool_name: i ? "利润荷包" : "投资款荷包", direction: i ? "IN" : "OUT",
    ledger_type: "BUSINESS", source_type: "TRANSFER", category: "TRANSFER", amount: "36.80", occurred_on: "2026-12-20",
    note: i ? "目标侧备注" : "来源侧备注",
  }));
  await page.route(/\/api\/cashflows(?:\?|$)/, route => {
    const q = new URL(route.request().url()).searchParams;
    const items = legs.filter(row => !q.has("flow_no") || q.get("flow_no") === row.flow_no)
      .map(row => ({ ...row, transfer_pair_state: "paired", transfer_peer: legs.find(other => other.id !== row.id) }));
    return route.fulfill({ json: { items, total: items.length, total_in: "36.80", total_out: "36.80", count_in: 1, count_out: 1 } });
  });
  await page.route("**/api/reconciliations/page*", route => route.fulfill({ json: {
    items: [1, 2].map(id => ({ id, pool_id: 1, reconciled_on: "2026-12-20", created_at: "2026-12-20T09:00:00",
      resolved_at: "2026-12-20T12:00:00", operator: "登记甲", resolved_by: "核销乙", status: "RESOLVED",
      system_balance: "80", statement_balance: "78", difference: "-2", operation_operators: [],
      registration_reason: id === 1 ? "回单晚到" : null, resolution_reason: id === 1 ? "次日已收到回单" : null,
      historical_reason: id === 2 ? "旧账; 原因含分号; 保留全文" : null })),
    total: 2, totals: { open: 0, resolved: 2, calibrated: 0, matched: 0 }, open_difference: "0.00",
  } }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/funds?tab=cashflows");
    await page.reload();
    for (const [i, leg] of legs.entries()) {
      const row = page.locator('tr[data-row-key="' + leg.id + '"]').first();
      const main = row.getByRole("button", { name: leg.flow_no, exact: true });
      if (width === 390 && !await main.isVisible()) await row.locator(".h5-record__toggle").click();
      await main.click();
      const modal = page.getByRole("dialog", { name: "流水详情" });
      const pair = modal.getByLabel("划转两侧流水");
      await expect(pair).toContainText("划出");
      await expect(pair).toContainText("划入");
      const blocks = await pair.locator(":scope > div").evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })));
      expect(width === 390 ? blocks[0].x === blocks[1].x : blocks[0].y === blocks[1].y).toBe(true);
      await pair.getByRole("button", { name: legs[1-i].flow_no }).click();
      await expect(modal).toContainText(legs[1-i].note);
      await modal.getByRole("button", { name: "返回原记录" }).click();
    }
    await page.getByRole("tab", { name: "对账", exact: true }).click();
    for (const id of [1, 2]) {
      const row = page.locator('.reconciliation-panel tr[data-row-key="' + id + '"]').first();
      if (width === 390) await row.locator(".h5-record__toggle").click();
      await row.getByText("处理记录", { exact: true }).click();
      if (id === 2) await expect(row).toContainText("历史原文：旧账; 原因含分号; 保留全文");
      else {
        await expect(row).toContainText("登记原因：回单晚到");
        await expect(row).toContainText("核销说明：次日已收到回单");
      }
    }
  }
});
