import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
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
    await expect(expense.locator(".fund-proof-heading strong")).toHaveText("支出凭证");
    await expect(expense.locator(".fund-proof-upload")).toBeVisible();
    await expense.getByRole("button", { name: /删\s*除/ })[action]();
    await expect(expense).toHaveCount(0);
    payments.push(["OUT", "100.25"]);
  }
  const order: Order = await send(create.getByRole("button", { name: "创建订单" }), "/orders");
  await expect(create).toBeHidden();
  await checks.check(order, account, "入库", payments, false);
  const path = "/orders/" + order.id;
  async function ledger(label: string) {
    if (mobile) {
      await page.goto("/#/business/ledger/" + order.id);
      await page.locator(".orders-ledger-h5-detail").getByRole("button", { name: "操作", exact: true }).tap();
      await page.getByRole("menuitem", { name: label, exact: true }).tap();
    } else {
      await page.goto("/#/business/ledger?keyword=" + order.order_no);
      const row = page.locator("tr.ant-table-row").filter({ hasText: order.order_no });
      if (label === "取消") await chooseLedgerAction(row, label);
      else await row.getByRole("button", { name: label, exact: true }).click();
    }
  }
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
  await ledger("取消");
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
  await ledger("分润配置");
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
  await ledger("分润配置");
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

test.describe("PC 订单闭环", () => {
  test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15000 });
  test("PC 回收全额退款回库再售后保存亏损分润", async ({ page, request }, info) => verify({ page, request }, info, "HS", false));
  test("PC 提号售出重试后部分退款回库再售并核对分润", async ({ page, request }, info) => verify({ page, request }, info, "TH", false));
  test("PC 代挂零退款回库再售后保存佣金分润", async ({ page, request }, info) => verify({ page, request }, info, "DG", false));
});
test.describe("H5 订单闭环", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, actionTimeout: 15000 });
  test("H5 回收全额退款回库再售后保存亏损分润", async ({ page, request }, info) => verify({ page, request }, info, "HS", true));
  test("H5 提号售出重试后部分退款回库再售并核对分润", async ({ page, request }, info) => verify({ page, request }, info, "TH", true));
  test("H5 代挂零退款回库再售后保存佣金分润", async ({ page, request }, info) => verify({ page, request }, info, "DG", true));
});
