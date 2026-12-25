import { expect, test, type Page } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";

test.beforeEach(installUiMock);

async function checkFollowup(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  const { customer, lead } = uiContacts;
  const open = { ...lead, budget: "0.00" };
  const closed = { ...lead, id: 12, lead_no: "XQ0112", status: "CLOSED" };
  await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const items = params.get("status") === "OPEN" ? [open] : [open, closed];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.route(/\/api\/customers\/options(?:\?|$)/, route => route.fulfill({ json: [
    { id: 15, customer_no: "CUS0015", display_name: "同名客户", contact_hint: "尾号1234" },
  ] }));
  await page.goto("/#/customers");
  await page.getByRole("tab", { name: "客户需求池" }).click();
  await page.getByRole("button", { name: /^待跟进\s*1$/ }).click();
  await expect(page.getByText(closed.lead_no, { exact: true })).toBeHidden();
  if (width === 390) {
    const card = page.getByRole("button", { name: new RegExp(open.lead_no) });
    await expect(card).toContainText(open.target);
    await expect(card).toContainText("¥0.00");
    await expect(card).not.toContainText("订单利润");
  }
  await page.getByRole("button", { name: "清除待跟进筛选" }).click();
  await expect(page.getByText(closed.lead_no, { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "客户档案" }).click();
  if (width === 390) {
    await page.getByRole("button", { name: new RegExp(customer.customer_no) }).click();
    await page.getByRole("button", { name: "操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "合并" }).click();
  } else {
    await page.getByRole("button", { name: "更多客户操作" }).click();
    await page.getByRole("button", { name: "合并", exact: true }).click();
  }
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").click();
  await page.getByText(/尾号1234/).click();
  await expect(dialog.getByText(`将 ${customer.customer_no} ${customer.display_name} 并入 CUS0015 同名客户，保留 CUS0015 同名客户。`)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认合并" })).toBeVisible();
}

test("桌面客户需求筛选与合并方向核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => checkFollowup(page, 1440));
test("手机客户需求筛选与合并方向核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => checkFollowup(page, 390));

async function checkCustomerContext(page: Page, width: number) {
  const mobile = width === 390;
  const { customer, lead, party } = uiContacts;
  await page.route(/\/api\/leads\/\d+\/order-options/, route => route.fulfill({ json: [] }));
  await page.setViewportSize({ width, height: 844 });
  await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const items = params.has("customer_id") && params.get("customer_id") !== String(customer.id) ? [] :
      params.has("customer_id") && !params.has("status") ? [{ ...lead, status: "CLOSED", target: "历史需求" }] :
      [{ ...lead, budget: "0.00", note: "联系后确认" }];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.goto("/#/customers");
  await page.getByRole(mobile ? "button" : "link", { name: new RegExp(customer.customer_no) }).click();
  const section = page.getByRole("region", { name: "客户需求", exact: true });
  await expect(section).toContainText("¥0.00");
  await section.getByText(lead.target, { exact: false }).first().click();
  await expect(section.getByText("联系后确认")).toBeVisible();
  await section.getByText("全部需求").click();
  await expect(section).toContainText("历史需求");

  for (const [action, title] of [["关闭", "关闭客户需求"], ["转单", "需求转单"]]) {
    await page.goto("/#/customers");
    await page.reload();
    await page.getByRole("tab", { name: "客户需求池" }).click();
    if (mobile) await page.getByRole("button", { name: new RegExp(lead.lead_no) }).click();
    const owner = mobile ? page.getByRole("region", { name: "需求详情" }) : page.getByRole("row").filter({ hasText: lead.lead_no });
    await owner.getByRole("button", { name: action, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: title });
    for (const text of [lead.lead_no, lead.target, customer.display_name]) await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  await page.route(/\/api\/counterparties\/options(?:\?|$)/, route => route.fulfill({ json: [
    { ...party, id: 52, display_name: "同行乙", counterparty_no: "CP0052", contact_hint: "尾号4321" },
  ] }));
  await page.goto("/#/customers");
  await page.reload();
  await page.getByRole("tab", { name: /^合作方/ }).click();
  if (mobile) {
    await page.getByRole("button", { name: new RegExp(party.counterparty_no) }).click();
    await page.getByRole("button", { name: "操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "合并" }).click();
  } else {
    await page.getByRole("row").filter({ hasText: party.counterparty_no }).getByRole("button", { name: /^合\s*并$/ }).click();
  }
  const merge = page.getByRole("dialog");
  await merge.getByRole("combobox").click();
  await page.getByText(/尾号4321/).click();
  await expect(merge.getByText(`将 ${party.counterparty_no} ${party.display_name} 并入 CP0052 同行乙，保留 CP0052 同行乙。`)).toBeVisible();
}

test("桌面档案需求、操作摘要与合作方合并核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty", "@v-customers-leads"] }, async ({ page }) => checkCustomerContext(page, 1440));
test("手机档案需求、操作摘要与合作方合并核对", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty", "@v-customers-leads"] }, async ({ page }) => checkCustomerContext(page, 390));

test("仅有客户查看权限时档案不加载客户需求", { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/api/leads/") || request.url().includes("/latest-followup")) requests.push(request.url());
  });
  await page.route("**/api/auth/me", route => route.fulfill({ json: {
    id: 91, role: "EMPLOYEE", username: "readonly", display_name: "档案查看员",
    permissions: ["account.self", "customer.read"], is_active: true, must_change_password: false,
  } }));
  await page.goto("/#/customers");
  await page.getByRole("link", { name: uiContacts.customer.customer_no }).click();
  await expect(page.getByRole("heading", { name: "关联订单" })).toBeVisible();
  await expect(page.getByRole("region", { name: "客户需求", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "最近一次人工跟进" })).toHaveCount(0);
  expect(requests).toEqual([]);
});

async function createFromProfile(page: Page, width: number) {
  const { customer, lead } = uiContacts;
  const target = "优先找可改绑的账号";
  let submitted: Record<string, unknown> | undefined;
  await page.setViewportSize({ width, height: 844 });
  await page.route(/\/api\/leads\/page(?:\?|$)/, route => {
    const items = submitted ? [{ ...lead, ...submitted, customer_id: customer.id }] : [];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.route("**/api/leads", route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { ...lead, ...submitted } });
  });
  await page.goto("/#/customers");
  await page.getByRole(width === 390 ? "button" : "link", { name: new RegExp(customer.customer_no) }).click();
  const section = page.getByRole("region", { name: "客户需求", exact: true });
  await section.getByText("全部需求").click();
  await section.getByRole("button", { name: "新增需求" }).click();
  const dialog = page.getByRole("dialog", { name: "新增客户需求" });
  await expect(dialog.getByText(customer.customer_no + " " + customer.display_name)).toBeVisible();
  await dialog.getByLabel("需求类型").click();
  await page.getByRole("option", { name: "找号", exact: true }).click();
  await dialog.getByLabel("跟进人", { exact: true }).click();
  await page.getByRole("option", { name: "种子用户2", exact: true }).click();
  await dialog.getByLabel("下次跟进日期").fill("2026-12-28");
  await dialog.getByLabel("需求目标").fill(target);
  await dialog.getByRole("button", { name: "创建需求" }).click();
  await expect(dialog).toBeHidden();
  expect(submitted).toMatchObject({ customer_id: customer.id, request_type: "FIND_ACCOUNT", target, followup_user_id: 2, next_followup_date: "2026-12-28" });
  await expect(section.getByText(target, { exact: false })).toBeVisible();
  await expect(section.getByRole("radio", { name: "待跟进" })).toBeChecked();
}

test("桌面从客户档案创建需求并刷新待跟进列表", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => createFromProfile(page, 1440));
test("手机从客户档案创建需求并刷新待跟进列表", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-leads"] }, async ({ page }) => createFromProfile(page, 390));

async function inspectLatestFollowup(page: Page, width: number) {
  const { customer } = uiContacts;
  await page.route("**/api/customers/options/by-ids?**", route => route.fulfill({ json: [customer] }));
  const note = "已电话确认\n" + "A".repeat(180);
  const conversation = { id: 237, account: "wx", name: "原始交易群", kind: "GROUP", owner_id: 1,
    can_manage: false, can_followup: false, customer_ids: [customer.id] };
  const record = { id: 9, conversation_id: conversation.id, customer_id: customer.id, note, created_by: "小林",
    status_code: null, status_label: null, created_at: "2026-12-25T11:20:00" };
  await page.setViewportSize({ width, height: 844 });
  if (width <= 640) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
  await page.route("**/api/wechat/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.split("/api/wechat/")[1];
    const replies: Record<string, unknown> = {
      [`customers/${customer.id}/latest-followup`]: record,
      [`customers/${customer.id}/followups`]: { items: [record], total: 1, limit: 10, offset: 0 },
      conversations: { items: [conversation], total: 1, offset: 0, limit: 1 },
      "recognition-settings": { voice_enabled: false, image_enabled: false },
      "analysis-settings": { auto_enabled: false }, "batch-analyses": { items: [] },
      [`conversations/${conversation.id}/followups`]: { items: [record], total: 1, latest_id: record.id },
      [`conversations/${conversation.id}/analyses`]: [],
      [`conversations/${conversation.id}/messages`]: { items: [], total: 0 },
    };
    if (path in replies) return route.fulfill({ json: replies[path] });
    return route.fallback();
  });
  await page.goto("/#/customers");
  await page.getByRole(width <= 640 ? "button" : "link", { name: new RegExp(customer.customer_no) }).click();
  const section = page.getByRole("region", { name: "最近一次人工跟进" });
  await expect(section.getByText("小林")).toBeVisible();
  if (width <= 640) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(section).toContainText("2026-12-25");
  const text = section.locator(".customer-followup-note");
  await expect(text).toHaveText(note);
  await expect.poll(() => text.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth && el.getBoundingClientRect().height > 40)).toBe(true);
  await section.getByRole("button", { name: "查看全部跟进" }).click();
  await section.getByRole("button", { name: "查看原会话" }).click();
  await expect(page.getByRole("dialog", { name: /原始交易群/ })).toBeVisible();
}

test("桌面客户档案可查看最近人工跟进并打开原会话", { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page }) => inspectLatestFollowup(page, 1440));
test("深色手机档案长跟进内容换行并打开原会话", { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page }) => inspectLatestFollowup(page, 390));

test("人工跟进加载失败可重试，纯状态和空记录分别展示", { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page }) => {
  const { customer } = uiContacts;
  let attempt = 0;
  await page.route(`**/api/wechat/customers/${customer.id}/latest-followup`, route => {
    attempt++;
    if (attempt === 1) return route.fulfill({ status: 500, json: { message: "读取失败" } });
    if (attempt === 2) return route.fulfill({ json: { id: 3, customer_id: customer.id, conversation_id: 25,
      created_at: "2026-12-25T15:20:00", created_by: "小林", note: null, status_code: "CALL", status_label: "已回访" } });
    return route.fulfill({ contentType: "application/json", body: "null" });
  });
  const open = async () => {
    await page.goto("/#/customers");
    await page.getByRole("link", { name: customer.customer_no }).click();
  };
  await open();
  const section = page.getByRole("region", { name: "最近一次人工跟进" });
  await section.getByRole("button", { name: "重新加载" }).click();
  await expect(section.getByText("状态更新为已回访")).toBeVisible();
  await page.reload();
  await open();
  await expect(section.getByText("暂无人工跟进记录")).toBeVisible();
  await expect(section.getByRole("button", { name: "查看原会话" })).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`客户需求我的待办按跟进日期筛选 ${width}`, { tag: ["@mock-ui", "@v-customers-leads"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/customers");
    await page.getByRole("tab", { name: "客户需求池" }).click();
    for (const [label, bucket] of [["我的待办", "ALL"], ["今天要跟", "TODAY"], ["已逾期", "OVERDUE"]]) {
      const request = page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname.endsWith("/leads/page") && url.searchParams.get("todo") === bucket;
      });
      await page.getByText(label, { exact: true }).click();
      expect(new URL((await request).url()).searchParams.has("created_from")).toBe(false);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

for (const width of [1440, 390]) {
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

for (const width of [1440, 390]) {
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

for (const width of [1440, 390]) {
  for (const [bound, label] of [["from", "2026-10-03 起"], ["to", "截至 2026-10-03"]]) {
    test(`客户订单单边期间与详情返回焦点（${width}，${bound}）`, { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const param = `trade_date_${bound}`;
      const request = page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === "/api/customers" && url.searchParams.has("limit") && url.searchParams.has(param);
      });
      await page.goto(`/#/customers?mine_orders=true&${param}=2026-10-03`);
      expect(new URL((await request).url()).searchParams.get(param)).toBe("2026-10-03");
      if (width === 390) await page.locator(".ui-filter-toggle:visible").click();
      const scope = page.locator(".customer-order-filter");
      await expect(scope).toContainText(label);
      const entry = page.getByRole(width === 390 ? "button" : "link", { name: new RegExp(uiContacts.customer.customer_no) });
      if (bound === "from") await entry.click();
      else {
        await entry.focus();
        await page.keyboard.press("Enter");
      }
      if (width === 390) await page.getByRole("button", { name: "返回客户列表" }).click();
      else await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
      await expect(entry).toBeFocused();
      await expect(scope).toBeVisible();
    });
  }
}
