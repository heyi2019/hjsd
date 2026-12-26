import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";
import { fillOrderAccount } from "../support/order-account";
import { chooseLedgerAction } from "../support/order-ledger";
import { selectParty } from "../support/party-selection";
import { orderChecks, type Order, type Payment } from "./order-resale-checks";

async function captureDialog(dialog: Locator, button: Locator, path: string) {
  // 等待字段配置、上一步的消息和入场动画结束，再校验当前弹窗底部操作可触达。
  await expect(dialog.getByText(/正在加载字段配置/)).toHaveCount(0);
  await expect(dialog.page().locator(".ant-message-notice:visible")).toHaveCount(0);
  await button.click({ trial: true });
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(dialog).toHaveCSS("opacity", "1");
  await dialog.page().screenshot({ path, animations: "disabled" });
}

async function openLedgerAction(page: Page, order: Order, mobile: boolean, label: string) {
  if (mobile) {
    await page.goto("/#/business/ledger/" + order.id);
    await page.locator(".orders-ledger-h5-detail").getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: label, exact: true }).tap();
  } else {
    await page.goto("/#/business/ledger?keyword=" + order.order_no);
    const row = page.locator("tr.ant-table-row").filter({ hasText: order.order_no });
    if (label === "取消售出") await chooseLedgerAction(row, label);
    else await row.getByRole("button", { name: label, exact: true }).click();
  }
}

const cases = {
  HS: { entry: /^自营·回收/, first: "160.25", refund: "160.25", resale: "80.25", expected: "-20.00" },
  TH: { entry: /^提号/, first: "160.25", refund: "60.25", resale: "200.25", expected: "200.00" },
  DG: { entry: /^代挂/, first: "65.25", refund: "0.00", resale: "134.75", expected: "200.00" },
};

async function verify({ page, request }: { page: Page; request: APIRequestContext }, info: TestInfo,
  kind: keyof typeof cases, mobile: boolean) {
  test.setTimeout(170000);
  const action = mobile ? "tap" : "click";
  const plan = cases[kind];
  const suffix = kind + "-" + Date.now();
  const account = "cycle-" + suffix;
  const game = "验收-" + suffix;
  const checks = await orderChecks(request, info);
  const payments: Payment[] = [];
  const setup = await request.post(process.env.ERP_E2E_API_BASE! + "/game-types", {
    headers: { "X-Dev-User": "admin" }, data: { name: game, channel_regions: [{ label: "测试区" }] },
  });
  expect(setup.status(), await setup.text()).toBe(201);
  const send = async (button: Locator, path: string, method = "POST") => {
    const waiting = page.waitForResponse(r => new URL(r.url()).pathname === "/api" + path && r.request().method() === method);
    await button[action]();
    const response = await waiting;
    expect(response.status(), await response.text()).toBe(method === "POST" ? 201 : 200);
    return response.json();
  };
  await page.goto("/");
  await page.getByRole("button", { name: plan.entry }).first()[action]();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, account, action);
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option-content");
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector")[action]();
  await options.filter({ hasText: "测试区" })[action]();
  if (kind === "HS") {
    await create.getByLabel("有无二次")[action]();
    await options.getByText("无", { exact: true })[action]();
  }
  await selectParty(page, request, create, kind === "TH" ? "counterparty" : "customer", "上家" + suffix);
  if (kind !== "DG") {
    await create.locator(kind === "HS" ? "#recovery_price" : "#th_purchase_amount").fill("100.25");
    await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector")[action]();
    await options.filter({ hasText: "投资款荷包" })[action]();
    await create.getByRole("button", { name: /增加支出/ })[action]();
    const expense = create.locator(".finance-expense-items__row");
    await expect(expense.locator(".fund-proof-upload")).toHaveCount(0);
    await expense.getByRole("button", { name: /删\s*除/ })[action]();
    await expect(expense).toHaveCount(0);
    payments.push(["OUT", "100.25"]);
  }
  const order: Order = await send(create.getByRole("button", { name: "创建订单" }), "/orders");
  await expect(create).toBeHidden();
  await checks.check(order, account, "入库", payments, false);
  const path = "/orders/" + order.id;
  async function sell(amount: string, resale: boolean) {
    // 首次加载列配置被延迟时，刚输入的关键词也不能被导航参数覆盖。
    const delayed = kind === "HS" && !resale;
    let release = () => {};
    if (delayed) {
      await page.goto("about:blank");
      const gate = new Promise<void>(resolve => { release = resolve; });
      await page.route("**/api/list-columns", async route => { await gate; await route.continue(); }, { times: 1 });
    }
    const input = page.getByRole("searchbox", { name: "搜索库存账号" });
    try {
      await page.goto("/#/business/inventory");
      await input.fill(account);
    } finally {
      release();
    }
    const target = mobile ? page.getByRole("button", { name: new RegExp(order.order_no) }).first()
      : page.locator("tr.ant-table-row").filter({ hasText: account });
    await expect(target).toBeVisible();
    await expect(input).toHaveValue(account);
    if (mobile) {
      await target.tap();
      await page.locator(".inventory-h5-detail").getByRole("button", { name: "操作", exact: true }).tap();
      await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    } else await target.getByRole("button", { name: "售出", exact: true }).click();
    const sale = page.getByRole("dialog", { name: /售出.*账号/ });
    await selectParty(page, request, sale, "customer", (resale ? "新买家" : "买家") + suffix);
    const field = kind === "DG" ? sale.getByLabel("利润", { exact: true }) : sale.getByLabel("售出金额");
    await field.fill(amount);
    await expect(sale.locator(".fund-proof-heading strong")).toHaveText("支付凭证");
    const button = sale.getByRole("button", { name: "确认售出" });
    const keys: Array<string | null> = [];
    if (!resale && kind === "TH") {
      await page.route("**/api" + path + "/stock-sale", async route => {
        keys.push(await route.request().headerValue("idempotency-key"));
        const response = await route.fetch();
        if (keys.length === 1 && response.status() === 201) return route.abort("timedout");
        return route.fulfill({ response });
      }, { times: 2 });
      await button[action]();
      await expect(sale.locator(".ui-error-banner")).toBeVisible();
      await expect(field).toHaveValue(amount);
    }
    await send(button, path + "/stock-sale");
    if (!resale && kind === "TH") {
      expect(keys[0]).toBeTruthy();
      expect(keys).toEqual([keys[0], keys[0]]);
    }
    await expect(sale).toBeHidden();
    payments.push(["IN", amount]);
    return checks.check(order, account, resale ? "再售" : "首售", payments, true);
  }
  await sell(plan.first, false);
  await openLedgerAction(page, order, mobile, "取消售出");
  const cancel = page.getByRole("dialog", { name: "取消 · " + order.order_no });
  await expect(cancel.getByLabel("账号操作摘要")).toContainText(account);
  await cancel.getByLabel("取消原因").fill("客户退款回库");
  await cancel.getByLabel("退款金额").fill(plan.refund);
  const upload = cancel.locator(".fund-proof-upload input[type=file]");
  await expect(upload).toHaveCount(plan.refund === "0.00" ? 0 : 1);
  if (plan.refund !== "0.00") {
    await upload.setInputFiles({ name: "退款凭证.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    await expect(cancel.getByRole("button", { name: "移除退款凭证.png" })).toBeVisible();
  }
  await captureDialog(cancel, cancel.getByRole("button", { name: "确认取消" }), info.outputPath("refund.png"));
  await send(cancel.getByRole("button", { name: "确认取消" }), path + "/events");
  await expect(cancel).toBeHidden();
  if (plan.refund !== "0.00") payments.push(["OUT", plan.refund]);
  await checks.check(order, account, "回库", payments, false);
  expect((await checks.allocation(order)).allocation_allowed).toBe(false);
  expect(await sell(plan.resale, true)).toBe(plan.expected);
  const initial = await checks.allocation(order);
  expect(initial).toMatchObject({ allocation_allowed: true, order_profit: plan.expected, rule_configured: true });
  await openLedgerAction(page, order, mobile, "分润配置");
  const dialog = page.getByRole("dialog", { name: "分润 · " + order.order_no });
  const recipient = initial.form_rows.findIndex((row: { employee_ids: number[] }) => row.employee_ids.length > 0);
  expect(recipient).toBeGreaterThanOrEqual(0);
  await dialog.getByLabel("比例").nth(recipient).fill(checks.remaining(initial.company_rate));
  await expect(dialog.getByLabel("金额").nth(recipient)).toHaveValue(initial.allocatable_profit);
  await send(dialog.getByRole("button", { name: /^确\s*定$/ }), path + "/profit-allocations", "PUT");
  await expect(dialog).toBeHidden();
  await checks.verifySplit(order, plan.expected);
  await checks.check(order, account, "保存分润", payments, true);
  await page.reload();
  await openLedgerAction(page, order, mobile, "分润配置");
  await expect(dialog.getByRole("button", { name: "编辑", exact: true })).toBeEnabled();
  await expect(dialog.getByLabel("金额").nth(recipient)).toHaveValue(initial.allocatable_profit);
  const edit = dialog.getByRole("button", { name: "编辑", exact: true });
  await captureDialog(dialog, edit, info.outputPath("allocation.png"));
  if (mobile) {
    const amount = dialog.getByLabel("金额").nth(recipient);
    await edit.tap();
    await amount.fill("0");
    await dialog.getByRole("button", { name: "取消", exact: true }).tap();
    await expect(amount).toHaveValue(initial.allocatable_profit);
    await expect(amount).toBeDisabled();
    await edit.tap();
    await send(dialog.getByRole("button", { name: "保存", exact: true }), path + "/profit-allocations", "PUT");
    await expect(dialog).toBeHidden();
    await checks.verifySplit(order, plan.expected);
  }
}

async function verifyReturnGuards(page: Page, request: APIRequestContext, info: TestInfo, mobile: boolean) {
  const base = process.env.ERP_E2E_API_BASE!;
  const headers = { "X-Dev-User": "admin" };
  const pool_id = await fundingAccount(request, base);
  const game_account = "return-" + crypto.randomUUID().slice(0, 10);
  const action = mobile ? "tap" : "click";
  const post = async (path: string, data: object, status = 201) => {
    const response = await request.post(base + path, {
      headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data,
    });
    expect(response.status(), path + " " + await response.text()).toBe(status);
    return response.json();
  };
  const read = async (path: string) => {
    const response = await request.get(base + path, { headers });
    expect(response.status(), path).toBe(200);
    return response.json();
  };
  const create = (confirm_repurchase: boolean): Promise<Order> => post("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01", confirm_repurchase,
    account_snapshot: { game_account, game_password: "E2E-pass", channel_region: "测试区", game_type: "王者荣耀" },
    initial_buy: { amount: "100.00", pool_id, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const sell = (order: Order) => post("/orders/" + order.id + "/events", {
    event_type: "SELL", amount: "150.00", pool_id, occurred_on: "2026-11-02", operator_user_ids: [1],
  });
  const old = await create(false);
  await sell(old);
  const current = await create(true);
  const stockPath = "/stocks/inventory/ledger?keyword=" + game_account;
  const oldFlows = await read("/cashflows?order_id=" + old.id);
  const submit = async (dialog: Locator, button: string, path: string) => {
    const result = page.waitForResponse(r => new URL(r.url()).pathname === "/api" + path && r.request().method() === "POST");
    await dialog.getByRole("button", { name: button, exact: true })[action]();
    const response = await result;
    expect(response.status(), await response.text()).toBe(422);
  };

  await openLedgerAction(page, old, mobile, "取消售出");
  const cancel = page.getByRole("dialog", { name: "取消 · " + old.order_no });
  await cancel.getByLabel("取消原因").fill("复购后尝试取消原售出");
  await cancel.getByLabel("退款金额").fill(mobile ? "0.00" : "50.00");
  await submit(cancel, "确认取消", "/orders/" + old.id + "/events");
  await expect(cancel).toContainText("已有未售出库存账号");
  await page.screenshot({ path: info.outputPath("duplicate-return.png"), animations: "disabled" });
  expect(await read("/cashflows?order_id=" + old.id)).toEqual(oldFlows);
  expect(await read("/orders/" + old.id + "/ledger-row")).toMatchObject({ status: "COMPLETED", account_status: "SOLD" });
  expect(await read(stockPath)).toMatchObject({ total: 1, items: [{ order: { id: current.id } }] });

  // 取消入库自动取设备日期。模拟客户端日期错误，实际点击零退回并验证弹窗保留。
  await page.goto("about:blank");
  await page.clock.setFixedTime(new Date("2026-10-28T12:00:00+08:00"));
  await page.goto("/#/business/inventory");
  const input = page.getByRole("searchbox", { name: "搜索库存账号" });
  await input.fill(game_account);
  await input.press("Enter");
  const row = mobile ? page.getByRole("button", { name: new RegExp(old.order_no + "|" + current.order_no) })
    : page.locator("tr.ant-table-row").filter({ hasText: game_account });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(current.order_no);
  if (mobile) {
    await row.tap();
    await page.locator(".inventory-h5-detail").getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "取消", exact: true }).tap();
  } else {
    await row.getByRole("button", { name: "取消", exact: true }).click();
  }
  const offsale = page.getByRole("dialog", { name: /取消入库登记/ });
  await offsale.getByLabel("取消原因").fill("检查跨月日期");
  await offsale.getByLabel("退回金额").fill("0.00");
  const path = "/orders/" + current.id;
  await submit(offsale, "确认退款", path + "/inventory-offsale");
  await expect(offsale).toContainText("不能早于");
  await page.screenshot({ path: info.outputPath("inventory-date.png"), animations: "disabled" });
  expect(await read(path + "/ledger-row")).toMatchObject({ status: "ACTIVE", account_status: "WAITING" });

  // 没有独立按钮的通用事件直接走真实接口，随后重新加载台账核对结果。
  const sale = await sell(current);
  const refund = { event_type: "CANCEL", reason: "售出退款", occurred_on: "2026-11-03", pool_id,
    offset_event_id: sale.event.id };
  await post(path + "/events", { ...refund, amount: "50", finalize_sale_cancel: true });
  await post(path + "/events", { ...refund, amount: "100" });
  await post(path + "/events", { event_type: "DELIVER", delivery_direction: "SELL", note: "旧售出交付",
    occurred_on: "2026-11-04" }, 422);
  expect(await read(stockPath)).toMatchObject({ total: 1, items: [{ order: { id: current.id } }] });
  await post("/installments/stock-sale", { order_id: current.id, principal: "150", down_payment: "50", periods: 1,
    per_period: "100", first_due_on: "2026-12-04", paid_on: "2026-11-04", pool_id });
  await post(path + "/events", { event_type: "BUY", amount: "5", pool_id, occurred_on: "2026-11-05" }, 422);
  expect(await read(path + "/ledger-row")).toMatchObject({ status: "INSTALLMENT", account_status: "SOLD" });
  expect((await read(stockPath)).total).toBe(0);
  await page.goto("about:blank");
  await page.goto("/#/business/ledger?keyword=" + current.order_no);
  const ledger = mobile ? page.getByRole("button", { name: new RegExp(current.order_no) }).first()
    : page.locator("tr.ant-table-row").filter({ hasText: current.order_no });
  await expect(ledger).toContainText("分期");
}

test.describe("PC 订单闭环", () => {
  test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15000 });
  test("PC 复购回库与跨月零退回拦截后核对补退、交付和分期再售", async ({ page, request }, info) =>
    verifyReturnGuards(page, request, info, false));
  test("PC 提号售出重试后部分退款回库再售并核对分润", async ({ page, request }, info) => verify({ page, request }, info, "TH", false));
});
test.describe("H5 订单闭环", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, actionTimeout: 15000 });
  test("H5 复购回库与跨月零退回拦截后核对补退、交付和分期再售", async ({ page, request }, info) =>
    verifyReturnGuards(page, request, info, true));
  test("H5 代挂零退款回库再售后保存佣金分润", async ({ page, request }, info) => verify({ page, request }, info, "DG", true));
});
