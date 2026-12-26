import { expect, test } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";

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
