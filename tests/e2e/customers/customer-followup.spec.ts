import { expect, test } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";
import { fundingAccount } from "../support/funding-account";
import { defaultWorkspace } from "../support/default-workspace";
import { api, workflow } from "../support/modal-workflows";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [390]) {
  test(`待办登记跟进改期并查看档案来源 ${width}`, { tag: ["@mock-ui", "@v-customers-leads", "@v-customers-profiles"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    const { customer } = uiContacts;
    const lead = { ...uiContacts.lead, revision: "r1", next_followup_date: "2026-12-26" };
    const entry = { id: 41, lead_id: lead.id, note: "客户确认周一回访", created_at: "2026-12-26T12:00:00",
      created_by: "小林", next_followup_date: "2026-12-28" };
    let saved = false;
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
      const unassigned = new URL(route.request().url()).searchParams.get("todo") === "UNASSIGNED";
      return route.fulfill({ json: { items: unassigned ? [] : [lead], total: unassigned ? 0 : 1 } });
    });
    await page.route(`**/api/leads/${lead.id}`, route => route.fulfill({ json: lead }));
    await page.route(`**/api/leads/${lead.id}/followups`, route => {
      if (route.request().method() === "GET") return route.fulfill({ json: saved ? [entry] : [] });
      expect(route.request().postDataJSON()).toEqual({ note: entry.note, next_followup_date: entry.next_followup_date, expected_revision: "r1" });
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      saved = true;
      return route.fulfill({ status: 201, json: entry });
    });
    await page.route(`**/api/wechat/customers/${customer.id}/latest-followup`, route => route.fulfill({ json: entry }));
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户需求池" }).click();
    const unassigned = page.waitForRequest(req => req.url().includes("/leads/page?") && req.url().includes("todo=UNASSIGNED"));
    await page.getByText("未分配待跟进", { exact: true }).click();
    await unassigned;
    await page.getByText("我的待办", { exact: true }).click();
    await page.getByRole("button", { name: "记跟进" }).click();
    const dialog = page.getByRole("dialog", { name: "记跟进" });
    await dialog.getByLabel("跟进内容").fill(entry.note);
    await dialog.getByLabel("下次跟进日期").fill(entry.next_followup_date);
    await dialog.getByRole("button", { name: "保存跟进" }).click();
    await expect(dialog).toBeHidden();
    expect(saved).toBe(true);
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户档案" }).click();
    await page.getByRole(width === 390 ? "button" : "link", { name: new RegExp(customer.customer_no) }).click();
    const latest = page.getByRole("region", { name: "最近一次人工跟进" });
    await expect(latest).toContainText(entry.note);
    await page.route(`**/api/wechat/customers/${customer.id}/followups?**`, route => route.fulfill({ json: { items: [entry], total: 1, limit: 10, offset: 0 } }));
    await latest.getByRole("button", { name: "查看全部跟进" }).click();
    await latest.getByRole("button", { name: "查看原需求" }).click();
    await expect(latest.getByRole("region", { name: "需求跟进记录" })).toContainText(entry.note);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

for (const width of [1440]) {
  test(`未分配需求一键认领并核对待办数量与未排期 ${width}`, { tag: ["@mock-ui", "@v-customers-leads"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    const lead = { ...uiContacts.lead, followup_user_id: null, next_followup_date: null };
    let claims = 0;
    let scheduled = false;
    await page.route(`**/api/leads/${lead.id}/schedule`, route => {
      expect(route.request().postDataJSON()).toEqual({ expected_revision: "r1", next_followup_date: "2026-12-14" });
      scheduled = true;
      return route.fulfill({ json: lead });
    });
    await page.route(`**/api/leads/${lead.id}/claim`, route => {
      expect(route.request().method()).toBe("POST");
      claims++;
      return route.fulfill({ json: { ...lead, followup_user_id: 1 } });
    });
    await page.route(/\/api\/leads\/summary(?:\?|$)/, route => route.fulfill({ json: {
      total_count: 6, open_count: 6, today_count: 2, overdue_count: 3,
    } }));
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
      const bucket = new URL(route.request().url()).searchParams.get("todo");
      const items = (bucket === "UNASSIGNED" && claims) || (bucket === "UNDATED" && scheduled) ? [] : [{
        ...lead, revision: "r1", followup_user_id: claims ? 1 : null,
        next_followup_date: scheduled ? "2026-12-14" : null, overdue_days: scheduled ? 12 : 0,
      }];
      return route.fulfill({ json: { items, total: items.length } });
    });
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户需求池" }).click();
    await page.getByText("未分配待跟进", { exact: true }).click();
    const claim = page.getByRole("button", { name: "我来跟进" });
    await claim.click();
    await expect(claim).toBeHidden();
    expect(claims).toBe(1);
    await page.getByText("我的待办", { exact: true }).click();
    const dates = page.locator(".lead-todo-dates");
    await expect(dates).toContainText("今天要跟 2");
    await expect(dates).toContainText("已逾期 3");
    const request = page.waitForRequest(req => req.url().includes("/leads/page?") && req.url().includes("todo=UNDATED"));
    await dates.getByText("未排期", { exact: true }).click();
    await request;
    await expect(page.getByText(lead.lead_no, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "约日期" }).click();
    const dialog = page.getByRole("dialog", { name: "约日期" });
    await expect(dialog.getByLabel("跟进内容")).toHaveCount(0);
    await dialog.getByLabel("下次跟进日期").fill("2026-12-14");
    await dialog.getByRole("button", { name: "保存日期" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "约日期" })).toBeHidden();
    await dates.getByText("已逾期", { exact: true }).click();
    await expect(page.getByText(/逾期 12 天/).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("电脑认领后在手机详情排期，返回未排期列表不再显示该需求", async ({ page, request }, info) => {
  const { call, tag } = workflow(page, request, info);
  const team = await defaultWorkspace(request);
  const username = "lead_" + crypto.randomUUID().slice(0, 8);
  const role = await call("/roles", { name: tag + "跟进", permissions: ["lead.read", "lead.update", "customer.read"] });
  await call("/users", { username, display_name: username, password: "first-pass-1", role: role.code,
    owner_scope: "ALL", team_ids: [team.id] });
  const lead = await call("/leads", { customer_input: { display_name: tag + "跨端客户", source: "INTRO" },
    request_type: "FIND_ACCOUNT", target: "跨端排期联测" });
  const login = await call("/auth/login", { username, password: "first-pass-1" });
  const changed = await request.post(api + "/auth/change-password", {
    headers: { Authorization: "Bearer " + login.access_token },
    data: { old_password: "first-pass-1", new_password: "second-pass-2" },
  });
  expect(changed.status()).toBe(200);
  const headers = { Authorization: "Bearer " + (await changed.json()).access_token };
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
  await page.route("**/api/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/customers?tab=leads");
  await page.getByText("未分配待跟进", { exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: lead.lead_no });
  const claimed = page.waitForResponse(res => res.url().endsWith(`/leads/${lead.id}/claim`));
  await row.getByRole("button", { name: "我来跟进" }).click();
  const result = await claimed;
  expect(result.status(), await result.text()).toBe(200);
  await expect(row).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText("我的待办", { exact: true }).click();
  const pending = page.waitForResponse(res => res.url().includes("todo=UNDATED"));
  await page.getByText("未排期", { exact: true }).click();
  await pending;
  const card = page.getByRole("button", { name: lead.lead_no, exact: true });
  // 点击卡片编号区域，避开居中的快捷操作。
  await card.click({ position: { x: 35, y: 20 } });
  const detail = page.getByRole("region", { name: "需求详情" });
  await detail.getByRole("button", { name: "约日期" }).click();
  const dialog = page.getByRole("dialog", { name: "约日期" });
  await dialog.getByLabel("下次跟进日期").fill("2027-01-10");
  await dialog.getByRole("button", { name: "保存日期" }).click();
  await expect(detail.getByText("2027-01-10", { exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: "约日期" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "记跟进" })).toBeVisible();
  await page.getByRole("button", { name: /^返回/ }).first().click();
  await expect(page.getByText("未排期", { exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  const persisted = await request.get(`${api}/leads/${lead.id}`, { headers });
  expect((await persisted.json()).next_followup_date).toBe("2027-01-10");
});

for (const width of [1440, 390]) {
  test(`档案保留订单和合并跟进，按查看权限隐藏分期 ${width}`, {
    tag: ["@mock-ui", "@v-customers-profiles"],
  }, async ({ page }) => {
    const { customer } = uiContacts;
    const me = workspace["auth/me"];
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...me, role: "OPERATOR", permissions: me.permissions.filter(code => !code.startsWith("installment.")),
    } }));
    await page.route(`**/api/customers/${customer.id}/detail`, route => route.fulfill({ json: {
      customer, overview: { order_count: 1, installment_remaining_total: "1200", overdue_period_count: 1 },
      business: [{ order_id: 21, order_no: "HS0021", order_type: "HS", status: "ACTIVE", roles: ["BUYER"] }],
      installments: [{ id: 1, inst_no: "HS0021-INS01", order_id: 21, order_no: "HS0021", remaining_amount: "1200" }],
    } }));
    await page.route(`**/api/wechat/customers/${customer.id}/latest-followup`, route => route.fulfill({ json: {
      id: 1, conversation_id: 111, customer_id: 999, source_customer_no: "CUS-0999", note: "历史微信跟进",
      created_at: "2026-12-22T09:00:00", created_by: "小林",
    } }));
    await page.goto("/#/customers");
    if (width === 390) await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    else await page.getByRole("row").filter({ hasText: customer.customer_no }).getByRole("button", { name: "详情" }).click();
    const detail = width === 390 ? page.getByRole("region", { name: "客户详情" }) : page.getByRole("dialog");
    await expect(detail.getByText("CUS-0999", { exact: true })).toBeVisible();
    await expect(detail.getByText("HS0021", { exact: true })).toBeVisible();
    await expect(detail.getByText(/分期收款|分期应收|分期已收|剩余应收|逾期期数|HS0021-INS01/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("分期售出后电脑和手机只在还款人档案显示合约应收与逾期", async ({ page, request }, info) => {
  const { call, tag, go } = workflow(page, request, info);
  const seller = (await call("/customers", { display_name: tag + "原卖家" })).customer;
  const buyer = (await call("/customers", { display_name: tag + "买家" })).customer;
  const day = "2026-10-17";
  const pool = await fundingAccount(request, api);
  const order = await call("/orders", {
    order_type: "HS", trade_date: day,
    customer_roles: [{ customer_id: seller.id, role: "SELLER" }, { customer_id: buyer.id, role: "BUYER" }],
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: tag + "分期", game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
  });
  await call(`/orders/${order.id}/events`, {
    event_type: "BUY", amount: "100", occurred_on: day, operator_user_ids: [1], pool_id: pool,
  });
  const contract = await call("/installments/stock-sale", {
    order_id: order.id, principal: "1200", down_payment: "0", periods: 1, per_period: "1200",
    first_due_on: day, paid_on: day, operator_user_ids: [1],
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const customer of [seller, buyer]) {
      const mobile = width === 390;
      await go(mobile ? `customers/profiles/${customer.id}` : `customers?customer_id=${customer.id}`);
      const detail = mobile ? page.getByRole("region", { name: "客户详情" }) : page.getByRole("dialog");
      await expect(detail.getByText(order.order_no, { exact: true }).first()).toBeVisible();
      await expect(detail.getByText("剩余应收", { exact: true })).toBeVisible();
      const number = detail.getByText(contract.inst_no, { exact: true });
      if (customer === buyer) {
        await expect(number).toBeVisible();
        await expect(detail).toContainText(/1,?200\.00/);
        await expect(detail).toContainText("逾期 1 期");
      } else {
        await expect(number).toHaveCount(0);
        await expect(detail).not.toContainText(/1,?200\.00|逾期 1 期/);
      }
    }
  }
});
