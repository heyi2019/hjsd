import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { fundingAccount } from "../support/funding-account";
import { orderParticipant } from "../support/order-participant";
import { fillOrderAccount } from "../support/order-account";
import { importWorkbook } from "../support/import-workbook";
import { defaultWorkspace } from "../support/default-workspace";
import { api, workflow } from "../support/modal-workflows";
import { chooseLedgerAction, openLedgerMenu } from "../support/order-ledger";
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
    if (label !== "分润配置") await chooseLedgerAction(row, label);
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
  const saleBody = { event_type: "SELL", amount: "150", pool_id, operator_user_ids: [1] };
  await post(path + "/events", { ...saleBody, occurred_on: "2026-10-31" }, 422);
  const sale = await sell(current);
  await post(path + "/events", { event_type: "OPERATE", operation_type: "CONSIGNMENT", occurred_on: "2026-11-02",
    form_extra: { consignment_platforms: ["千寻"] } }, 422);
  const refund = { event_type: "CANCEL", reason: "售出退款", occurred_on: "2026-11-03", pool_id,
    offset_event_id: sale.event.id };
  await post(path + "/events", { ...refund, amount: "50", finalize_sale_cancel: true });
  await post(path + "/events", { ...refund, amount: "100" });
  await post(path + "/events", { ...saleBody, occurred_on: "2026-11-02" }, 422);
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

async function verifyHistoricalRefund(page: Page, request: APIRequestContext, info: TestInfo, mobile: boolean) {
  const base = process.env.ERP_E2E_API_BASE!;
  const headers = { "X-Dev-User": "admin" };
  const action = mobile ? "tap" : "click";
  const read = async (path: string) => {
    const res = await request.get(base + path, { headers });
    expect(res.status(), await res.text()).toBe(200);
    return res.json();
  };
  const poolId = await fundingAccount(request, base);
  const pool = (await read("/pools")).find((item: { id: number }) => item.id === poolId);
  const number = (await read("/sequences")).find((row: { prefix: string }) => row.prefix === "HS").next_number;
  const operator = (await read("/auth/me")).username;
  const buffer = importWorkbook({
    主订单信息: [["订单号", "入库时间", "业务类型", "游戏账号/产品", "入库操作人"], [number, "2026-10-17", "回收", "历史-" + number, operator]],
    操作明细: [
      ["订单号", "事件号", "事件顺序", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "已过账"],
      [number, number + "-EV-BUY-01", "1", "买入", "2026-10-17", "100", "PRINCIPAL", pool.code, "是"],
      [number, number + "-EV-SELL-01", "2", "售出", "2026-10-18", "150", "GROSS", pool.code, "是"],
    ],
  });
  const uploaded = await request.post(base + "/order-imports/execute", { headers, multipart: {
    existing: "skip", sections: "events", file: { name: number + ".xlsx", buffer,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  } });
  expect(uploaded.status(), await uploaded.text()).toBe(200);
  expect((await uploaded.json()).created).toBe(1);
  const order: Order = (await read("/orders?keyword=" + number)).items.find((row: Order) => row.order_no === number);
  const path = "/orders/" + order.id;
  expect(await read(path)).toMatchObject({ status: "COMPLETED", account_id: null });
  await openLedgerAction(page, order, mobile, "登记退款");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("账号操作摘要")).toContainText("历史-" + number);
  await expect(dialog).not.toContainText("回库");
  await dialog.getByLabel("取消原因").fill("历史售出部分退款");
  const amount = dialog.getByLabel("退款金额");
  const button = dialog.getByRole("button", { name: "确认退款" });
  await amount.fill("0");
  await button[action]();
  await expect(dialog).toContainText("请输入大于 0 的退款金额");
  await amount.fill("10");
  await captureDialog(dialog, button, info.outputPath("unbound.png"));
  const posted = page.waitForResponse(r => r.url().endsWith(path + "/events") && r.request().method() === "POST");
  await button[action]();
  const response = await posted;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ event_type: "CANCEL", finalize_sale_cancel: false });
  await expect(dialog).toBeHidden();
  const detail = await read(path);
  expect(detail).toMatchObject({ status: "COMPLETED", account_id: null });
  expect(detail.events.find((event: { event_type: string }) => event.event_type === "SELL").cancellable_amount).toBe("140.00");
  const flows = await read("/cashflows?order_id=" + order.id);
  expect(flows.items.filter((flow: { category: string }) => flow.category === "CANCEL"))
    .toMatchObject([{ direction: "OUT", amount: "10.00", pool_id: poolId }]);
}

async function enterWithRole(page: Page, request: APIRequestContext, info: TestInfo, username: string,
  pool_id: number, permissions: string[]) {
  const { call, tag, go } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const role = await call("/roles", { name: tag + "库存操作" + username.slice(-3), permissions });
  const password = crypto.randomUUID();
  await call("/users", { username, display_name: username, password, role: role.code,
    owner_scope: "ALL", team_ids: [team.id], pool_ids: [pool_id] });
  const login = await call("/auth/login", { username, password });
  const change = await request.post(api + "/auth/change-password", { headers: { Authorization: "Bearer " + login.access_token },
    data: { old_password: password, new_password: crypto.randomUUID() } });
  expect(change.status(), await change.text()).toBe(200);
  const token = (await change.json()).access_token;
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
  await page.route("**/api/**", route => {
    const headers = { ...route.request().headers() };
    delete headers["x-dev-user"];
    return route.continue({ headers: { ...headers, Authorization: "Bearer " + token } });
  });
  const me = page.waitForResponse(r => r.url().endsWith("/auth/me"));
  await go("business/inventory");
  const user = await (await me).json();
  expect(user.username).toBe(username);
  expect([...user.permissions].sort()).toEqual(permissions.sort());
  return token;
}

async function verifyStockRole(page: Page, request: APIRequestContext, info: TestInfo) {
  test.setTimeout(100000);
  const { call, mobile, go, btn, click, dialog, send } = workflow(page, request, info);
  const pool_id = await fundingAccount(request, api);
  const username = "stock_" + crypto.randomUUID().slice(0, 8);
  const order: Order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01",
    account_snapshot: { game_account: username, game_password: "E2E-pass", channel_region: "测试区", game_type: "王者荣耀" },
    initial_buy: { amount: "100", pool_id, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const path = "/orders/" + order.id;
  const deliver = { event_type: "DELIVER", delivery_direction: "BUY", operator_user_ids: [1], note: "买号交付" };
  await call(path + "/events", { ...deliver, occurred_on: "2026-11-01" });
  await call(path + "/events", { event_type: "SELL", amount: "150", pool_id, occurred_on: "2026-11-02", operator_user_ids: [1] });
  const purchase = await call(path + "/events", { event_type: "BUY", amount: "120", pool_id, occurred_on: "2026-11-03" });
  const delivery = await call(path + "/events", { ...deliver, occurred_on: "2026-11-03" });
  expect(delivery.event.operator_user_ids).toEqual([1]);
  const buys = (await call(path)).events.filter((row: { event_type: string }) => row.event_type === "BUY");
  expect(buys.find((row: { id: number }) => row.id !== purchase.event.id).cancellable_amount).toBe("0.00");

  // 真实岗位，允许寄售和取消入库，不能建单或走普通订单退款。
  const permissions = ["order.read", "inventory.read", "order.event.post", "inventory.cancel", "order.update"];
  await enterWithRole(page, request, info, username, pool_id, permissions);
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(username);
  if (mobile) {
    await click(page.getByRole("button", { name: new RegExp(order.order_no) }).first());
    await btn("操作", page.locator(".inventory-h5-detail"));
  } else await btn("运营", page.locator("tr.ant-table-row").filter({ hasText: username }));
  await click(page.getByRole("menuitem", { name: "寄售（上架）" }));
  await expect(dialog.getByText("暂无上架记录")).toBeVisible();
  await click(dialog.getByRole("combobox", { name: "寄售平台" }));
  await click(page.locator(".ant-select-dropdown:visible .ant-select-item-option:not(.ant-select-item-option-disabled)").first());
  await send("独立授权上架", "确认上架", path + "/events");
  await expect(dialog).toBeHidden();
  await openLedgerAction(page, order, mobile, "取消入库");
  await dialog.getByLabel("取消原因").fill("库存退回");
  await expect(dialog.getByLabel("退回金额")).toHaveValue(/^120(\.00)?$/);
  await dialog.getByLabel("退回金额").fill("20");
  // 仅有退款权限时原流水的账户不会回显，必须在授权选项中明确选择。
  await expect(dialog.locator(".fund-proof-upload")).toBeVisible();
  const receiver = dialog.getByRole("combobox", { name: /收款账户/ });
  await receiver.scrollIntoViewIfNeeded();
  await click(receiver);
  const available = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
  await expect(available).toHaveCount(1);
  await click(available.first());
  const posted = page.waitForRequest(r => r.url().endsWith(path + "/inventory-offsale"));
  await send("独立授权退回", "确认取消", path + "/inventory-offsale");
  expect((await posted).postDataJSON()).toMatchObject({ offset_event_id: purchase.event.id, pool_id });
  await expect(dialog).toBeHidden();
  expect(await call(path + "/ledger-row")).toMatchObject({ status: "CANCELLED", account_status: "VOID" });
  expect((await call("/cashflows?order_id=" + order.id)).items.filter((row: { category: string }) => row.category === "CANCEL"))
    .toMatchObject([{ direction: "IN", amount: "20.00" }]);
  if (mobile) {
    await go("business/ledger/" + order.id);
    await btn("操作", page.locator(".orders-ledger-h5-detail"));
  } else {
    await go("business/ledger?keyword=" + order.order_no);
    await openLedgerMenu(page.locator("tr.ant-table-row").filter({ hasText: order.order_no }));
  }
  await expect(page.getByRole("menuitem", { name: "编辑", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /运营|寄售（上架）|作图|描述/ })).toHaveCount(0);
}

async function verifyIndependentRead(page: Page, request: APIRequestContext, info: TestInfo) {
  test.setTimeout(110000);
  const { call, mobile, go, click } = workflow(page, request, info);
  const pool = await fundingAccount(request, api);
  const token = crypto.randomUUID().slice(0, 8);
  const order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01",
    account_snapshot: { game_account: token, game_password: "E2E-pass", channel_region: "测试区", game_type: "王者荣耀" },
    initial_buy: { amount: "100", pool_id: pool, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const detailRequests: string[] = [];
  page.on("request", r => {
    if (r.url().includes("/orders/" + order.id + "/execution-detail")) detailRequests.push(r.url());
  });
  await enterWithRole(page, request, info, "stock_" + token, pool, ["inventory.read"]);
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(token);
  const item = page.locator(mobile ? ".inventory-h5-row" : "tr.ant-table-row").filter({ hasText: token });
  await expect(item).toBeVisible();
  await click(item);
  await expect(item).toBeVisible();
  await page.screenshot({ path: info.outputPath("inventory-only.png"), animations: "disabled" });
  if (mobile) {
    await expect(item.locator("button.h5-card-trigger, .h5-card-button__arrow")).toHaveCount(0);
    await go("business/inventory/" + order.id + "/" + order.account_id);
    await expect(page).toHaveURL(/#\/business\/inventory$/);
    await expect(page.getByRole("searchbox", { name: "搜索库存账号" })).toBeVisible();
  } else await expect(page.locator(".ant-table-expanded-row:visible")).toHaveCount(0);
  await page.goto("about:blank");
  expect(detailRequests).toEqual([]);
  await page.unroute("**/api/**");
  await enterWithRole(page, request, info, "editor_" + token, pool,
    ["inventory.read", "order.read", "order.update", "order.create"]);
  await openLedgerAction(page, order, mobile, "编辑");
  await expect(page.getByRole("button", { name: "保存修改", exact: true })).toBeVisible();
  await expect(page.getByText(/正在加载字段配置/)).toHaveCount(0);
  await expect(page.getByText(/资金账户加载失败|当前角色无权/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /添加上架行|添加下架行/ })).toHaveCount(0);
  await expect(page.getByLabel(/编辑上架平台|编辑下架平台/)).toHaveCount(0);
  expect(detailRequests.length).toBeGreaterThan(0);
  const note = "独立编辑-" + token;
  await page.getByLabel("编辑账号备注", { exact: true }).fill(note);
  await page.screenshot({ path: info.outputPath("no-post.png"), animations: "disabled" });
  const saving = page.waitForResponse(r => r.url().endsWith("/orders/" + order.id + "/execution-edit")
    && r.request().method() === "PATCH");
  await click(page.getByRole("button", { name: "保存修改", exact: true }));
  const saved = await saving;
  expect(saved.status(), await saved.text()).toBe(200);
  expect(saved.request().postDataJSON().new_events ?? []).toEqual([]);
  expect((await call("/orders/" + order.id + "/execution-detail")).account.note).toBe(note);
}

async function verifyDelayedCashflow(page: Page, request: APIRequestContext, info: TestInfo) {
  const { call, tab } = workflow(page, request, info);
  const pool_id = await fundingAccount(request, api);
  const order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01",
    account_snapshot: { game_account: "delay-" + crypto.randomUUID().slice(0, 8), game_type: "王者荣耀", game_password: "E2E-pass", channel_region: "测试区" },
    initial_buy: { amount: "100", pool_id, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  let release!: () => void;
  const resume = new Promise<void>(resolve => { release = resolve; });
  const url = "**/api/orders/" + order.id;
  await page.route(url, async route => {
    const response = await route.fetch();
    await resume;
    await route.fulfill({ response });
  }, { times: 1 });
  const loading = page.waitForRequest(url);
  try {
    await openLedgerAction(page, order, false, "资金收支");
    await loading;
    await tab("库存中心");
    await expect(page.getByRole("searchbox", { name: "搜索库存账号" })).toBeVisible();
  } finally {
    const received = page.waitForResponse(url);
    release();
    await (await received).finished();
  }
  await tab("订单台账");
  await expect(page.getByRole("searchbox", { name: "搜索订单" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // 回到台账主动打开仍正常，证明拦截仅影响离开前的请求。
  await openLedgerAction(page, order, false, "资金收支");
  await expect(page.getByRole("dialog")).toContainText(order.order_no);
}

async function verifyIndependentAction(page: Page, request: APIRequestContext, info: TestInfo,
  mode: "普通编辑" | "收支登记" | "独立退款") {
  test.setTimeout(90000);
  const { call, click, mobile, dialog, tag } = workflow(page, request, info);
  const key = crypto.randomUUID().slice(0, 8);
  const pool = await fundingAccount(request, api);
  const order: Order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01",
    account_snapshot: { game_account: tag, game_password: "E2E-pass", game_type: "王者荣耀", channel_region: "测试区" },
    initial_buy: { amount: "100", pool_id: pool, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const path = "/orders/" + order.id;
  const permissions = ["inventory.read", ...(mode === "独立退款" ? ["inventory.cancel", "order.event.post"]
    : ["order.read", mode === "普通编辑" ? "order.update" : "order.event.post"])];
  const forbiddenRequests: string[] = [];
  page.on("request", req => {
    const url = new URL(req.url()).pathname;
    if ((mode === "独立退款" && url.endsWith("/execution-detail"))
      || (mode === "普通编辑" && url.endsWith("/users/options"))) forbiddenRequests.push(url);
  });
  const token = await enterWithRole(page, request, info, "staff_" + key, pool, permissions);
  const auth = { Authorization: "Bearer " + token };
  const submit = async (button: Locator, endpoint: string) => {
    const saved = page.waitForResponse(r => r.url().endsWith(path + endpoint) && r.request().method() !== "GET");
    await click(button);
    const result = await saved;
    expect(result.ok(), (await result.text()).slice(0, 250)).toBeTruthy();
    return result.request().postDataJSON();
  };
  if (mode === "普通编辑") {
    // 让备注先于库存字段配置可编辑，验证慢响应时不会提交半就绪的表单。
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname.endsWith("/order-form-fields")
      && url.searchParams.get("order_type_code") === "INVEDIT", async route => {
      await pending;
      // 交回岗位登录处理器，让配置请求沿用当前员工凭据。
      await route.fallback();
    });
    const save = page.getByRole("button", { name: "保存修改", exact: true });
    try {
      await openLedgerAction(page, order, mobile, "编辑");
      await page.getByLabel("编辑账号备注", { exact: true }).fill(tag);
      await expect(save).toBeDisabled();
    } finally {
      release();
    }
    await expect(save).toBeEnabled();
    await submit(save, "/execution-edit");
    expect((await call(path + "/execution-detail")).account.note).toBe(tag);
  } else {
    const refund = mode === "独立退款";
    if (refund) {
      expect((await request.get(api + path + "/execution-detail", { headers: auth })).status()).toBe(403);
      await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(tag);
      const row = page.locator(mobile ? ".inventory-h5-row" : "tr.ant-table-row").filter({ hasText: tag });
      if (mobile) {
        await click(row.getByRole("button", { name: "操作", exact: true }));
        await click(page.getByRole("menuitem", { name: "取消", exact: true }));
      } else await click(row.getByRole("button", { name: "取消", exact: true }));
      await dialog.getByLabel("取消原因").fill("库存退回");
      await expect(dialog.getByLabel("退回金额")).toHaveValue(/^100(\.00)?$/);
      await dialog.getByLabel("退回金额").fill("20");
    } else {
      await openLedgerAction(page, order, mobile, "资金收支");
      await click(dialog.getByText("收入", { exact: true }).last());
      await dialog.getByPlaceholder(/请输入(资金)?金额/).fill("10");
      await dialog.getByPlaceholder("请输入收支备注").fill(tag);
    }
    const selector = dialog.locator(".ant-select-selector").filter({ has: page.getByRole("combobox", {
      name: refund ? /收款账户/ : /资金账户/,
    }) });
    await click(selector);
    const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
    await expect(options).toHaveCount(1);
    await click(options.first());
    const button = dialog.getByRole("button", { name: refund ? "确认退款" : "保存", exact: true }).last();
    await captureDialog(dialog, button, info.outputPath("action.png"));
    const data = await submit(button, refund ? "/inventory-offsale" : "/cashflows");
    expect(data.pool_id).toBe(pool);
    expect(Number(data.amount)).toBe(refund ? 20 : 10);
    if (refund) expect((await call(path + "/ledger-row")).status).toBe("CANCELLED");
    else expect(data.direction).toBe("IN");
    await expect(dialog).toBeHidden();
  }
  expect(forbiddenRequests).toEqual([]);
}

async function verifyRecoveryOwner(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, call, go, mobile, btn, dialog } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const restricted = await call("/roles", { name: "回收受限" + tag, permissions: ["release.read"] });
  const owner = await call("/users", { username: "recover_" + crypto.randomUUID().slice(0, 8), display_name: tag,
    password: "first-pass-1", role: "OPERATOR", owner_scope: "SELF", team_ids: [team.id] });
  const day = "2026-10-17";
  const order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), owner_id: owner.id, trade_date: day,
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: tag, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [owner.id], sell_delivery_responsible_ids: [owner.id] },
  });
  await call("/orders/" + order.id + "/events", { event_type: "BUY", amount: "100", occurred_on: day,
    pool_id: await fundingAccount(request, api), operator_user_ids: [owner.id] });
  const contract = await call("/installments/stock-sale", { order_id: order.id, principal: "200",
    down_payment: "0", periods: 1, per_period: "200", first_due_on: day, paid_on: day });
  await call("/users/" + owner.id, { role: restricted.code }, "PATCH");
  await go("business/collections");
  if (mobile) {
    await btn(contract.inst_no);
    await btn("操作", dialog);
    await page.getByRole("menuitem", { name: "登记回收" }).tap();
  } else {
    await btn("更多", page.locator("tr.ant-table-row").filter({ hasText: contract.inst_no }));
    await btn("登记回收", page.locator(".contract-menu"));
  }
  await dialog.getByPlaceholder("请输入回收成本").fill("80");
  await dialog.getByLabel("回收说明").fill("核对回收订单归属");
  const submit = async () => {
    const result = page.waitForResponse(r => r.url().endsWith("/installments/" + contract.id + "/recover"));
    await btn("确认回收", dialog);
    return result;
  };
  const rejected = await submit();
  expect(rejected.status(), await rejected.text()).toBe(422);
  await expect(dialog).toContainText("订单负责人");
  expect(await call("/installments/" + contract.id + "/dispositions")).toHaveLength(0);
  await call("/users/" + owner.id, { role: "OPERATOR" }, "PATCH");
  const accepted = await submit();
  expect(accepted.status(), await accepted.text()).toBe(200);
  const recovered = (await accepted.json()).related_order_id;
  expect(recovered).not.toBe(order.id);
  expect((await call("/orders/" + recovered)).owner_id).toBe(owner.id);
}

async function verifySaleBeforeListing(page: Page, request: APIRequestContext, info: TestInfo) {
  const { call, mobile, go, click, btn } = workflow(page, request, info);
  const pool_id = await fundingAccount(request, api);
  const account = "listing-" + crypto.randomUUID().slice(0, 10);
  const order = await call("/orders", {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-11-01",
    account_snapshot: { game_account: account, game_password: "E2E-pass", channel_region: "测试区", game_type: "王者荣耀" },
    initial_buy: { amount: "100", pool_id, occurred_on: "2026-11-01" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  const path = "/orders/" + order.id;
  await call(path + "/events", {
    event_type: "OPERATE", operation_type: "CONSIGNMENT", occurred_on: "2026-11-08",
    form_extra: { consignment_platforms: ["平台甲"], listed_at: "2026-11-08T11:00" },
  });
  // 售出日期取自设备。用真实弹窗提交到服务端，核对拦截后保留录入内容和在库状态。
  await page.clock.setFixedTime(new Date("2026-11-05T12:00:00+08:00"));
  await go("business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
  if (mobile) {
    await click(page.getByRole("button", { name: new RegExp(order.order_no) }).first());
    await btn("操作", page.locator(".inventory-h5-detail"));
    await click(page.getByRole("menuitem", { name: "售出", exact: true }));
  } else await btn("售出", page.locator("tr.ant-table-row").filter({ hasText: account }));
  const sale = page.getByRole("dialog", { name: /售出.*账号/ });
  await selectParty(page, request, sale, "customer", "买家" + account);
  await sale.getByLabel("售出金额").fill("150.25");
  const posted = page.waitForResponse(r => r.url().endsWith(path + "/stock-sale") && r.request().method() === "POST");
  await btn("确认售出", sale);
  const result = await posted;
  expect(result.status(), await result.text()).toBe(422);
  await expect(sale.getByText("售出日期不能早于本轮上架日期", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(sale.getByLabel("售出金额")).toHaveValue("150.25");
  await page.screenshot({ path: info.outputPath("listing-sale.png"), animations: "disabled" });
  expect(await call(path + "/ledger-row")).toMatchObject({ status: "ACTIVE", account_status: "WAITING" });
  expect((await call("/cashflows?order_id=" + order.id)).items).toMatchObject([{ direction: "OUT", amount: "100.00" }]);
}

async function verifyIndependentCreate(page: Page, request: APIRequestContext, info: TestInfo) {
  const { call, click, dialog, mobile, tag } = workflow(page, request, info);
  const pool = await fundingAccount(request, api);
  const game = "建单" + tag;
  await call("/game-types", { name: game, channel_regions: [{ label: "测试区" }] });
  const username = "create_" + crypto.randomUUID().slice(0, 8);
  const token = await enterWithRole(page, request, info, username, pool,
    ["inventory.read", "order.read", "order.create", "order.event.post", "customer.read"]);
  const headers = { Authorization: "Bearer " + token };
  expect((await request.get(api + "/pools", { headers })).status()).toBe(403);
  await page.goto("/");
  await click(page.getByRole("button", { name: /^自营·回收/ }).first());
  await expect(dialog.locator("#payment_pool_id")).toBeAttached();
  await click(dialog.locator(".ant-select:has(#payment_pool_id) .ant-select-selector"));
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option-content");
  await expect(options).toHaveCount(1);
  await expect(dialog.getByText("当前角色无权查看业务账户")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("create-pool.png"), animations: "disabled" });
  await click(options.first());
  await fillOrderAccount(page, dialog, game, username, mobile ? "tap" : "click");
  await click(dialog.locator(".ant-select:has(#channel_region) .ant-select-selector"));
  await click(options.filter({ hasText: "测试区" }));
  await click(dialog.getByLabel("有无二次"));
  await click(options.getByText("无", { exact: true }));
  await selectParty(page, request, dialog, "customer", "上家" + tag);
  await dialog.locator("#recovery_price").fill("100.25");
  const saved = page.waitForResponse(r => r.url().endsWith("/orders") && r.request().method() === "POST");
  await click(dialog.getByRole("button", { name: "创建订单" }));
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  await expect(dialog).toBeHidden();
  const order = await response.json();
  const flows = await call("/cashflows?order_id=" + order.id);
  expect(flows.items).toMatchObject([{ direction: "OUT", amount: "100.25", pool_id: pool }]);
}

test.describe("PC 订单闭环", () => {
  test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15000 });
  test("PC 分期回收复查原负责人权限并保留新单归属", ({ page, request }, info) => verifyRecoveryOwner(page, request, info));
  test("PC 拦截上架前售出并保留在库状态及表单", ({ page, request }, info) => verifySaleBeforeListing(page, request, info));
  test("PC 独立建单岗选择授权账户并核对付款", ({ page, request }, info) => verifyIndependentCreate(page, request, info));
  test("PC 最小权限普通编辑保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "普通编辑"));
  test("PC 最小权限收支登记保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "收支登记"));
  test("PC 最小权限独立退款保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "独立退款"));
  test("PC 切换页签后忽略旧订单的资金弹窗响应", async ({ page, request }, info) =>
    verifyDelayedCashflow(page, request, info));
  test("PC 独立库存查看与订单编辑不触发未授权详情或新增运营", async ({ page, request }, info) =>
    verifyIndependentRead(page, request, info));
  test("PC 重新入库后独立授权寄售、退回与已出库菜单", async ({ page, request }, info) =>
    verifyStockRole(page, request, info));
  test("PC 历史订单导入后登记退款，拦截零元并核对资金与余额", async ({ page, request }, info) =>
    verifyHistoricalRefund(page, request, info, false));
  test("PC 复购回库与跨月零退回拦截后核对补退、交付和分期再售", async ({ page, request }, info) =>
    verifyReturnGuards(page, request, info, false));
  test("PC 提号售出重试后部分退款回库再售并核对分润", async ({ page, request }, info) => verify({ page, request }, info, "TH", false));
});
test.describe("H5 订单闭环", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, actionTimeout: 15000 });
  test("H5 分期回收复查原负责人权限并保留新单归属", ({ page, request }, info) => verifyRecoveryOwner(page, request, info));
  test("H5 拦截上架前售出并保留在库状态及表单", ({ page, request }, info) => verifySaleBeforeListing(page, request, info));
  test("H5 独立建单岗选择授权账户并核对付款", ({ page, request }, info) => verifyIndependentCreate(page, request, info));
  test("H5 最小权限普通编辑保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "普通编辑"));
  test("H5 最小权限收支登记保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "收支登记"));
  test("H5 最小权限独立退款保存与回读", async ({ page, request }, info) =>
    verifyIndependentAction(page, request, info, "独立退款"));
  test("H5 独立库存查看与订单编辑不触发未授权详情或新增运营", async ({ page, request }, info) =>
    verifyIndependentRead(page, request, info));
  test("H5 重新入库后独立授权寄售、退回与已出库菜单", async ({ page, request }, info) =>
    verifyStockRole(page, request, info));
  test("H5 历史订单导入后登记退款，拦截零元并核对资金与余额", async ({ page, request }, info) =>
    verifyHistoricalRefund(page, request, info, true));
  test("H5 复购回库与跨月零退回拦截后核对补退、交付和分期再售", async ({ page, request }, info) =>
    verifyReturnGuards(page, request, info, true));
  test("H5 代挂零退款回库再售后保存佣金分润", async ({ page, request }, info) => verify({ page, request }, info, "DG", true));
});
