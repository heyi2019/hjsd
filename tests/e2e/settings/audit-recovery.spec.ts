import { expect, test } from "@playwright/test";
import { installUiMock, uiContacts } from "../support/ui-mock";

test.beforeEach(installUiMock);

for (const width of [1440, 720, 641, 640, 390, 360]) {
  test(`审计按编号打开原始需求并回到原记录（${width}）`, { tag: ["@mock-ui", "@v-settings-audit", "@v-customers-leads"] }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const mobile = width <= 640;
    if (width === 720 || width === 360) {
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    }
    const lead = uiContacts.lead;
    await page.route("**/api/audit-logs/actions", route => route.fulfill({ json: { items: ["LEAD_CREATE"] } }));
    await page.route(/\/api\/audit-logs(?:\?|$)/, route => {
      const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
      return route.fulfill({ json: { total: 21, items: [{
        id: offset ? 361 : 360, entity_type: "lead", entity_id: lead.lead_no,
        action: "LEAD_CREATE", actor: "admin", occurred_at: "2026-12-06T10:00:00",
      }] } });
    });
    await page.route(`**/api/leads/by-number/${lead.lead_no}`, route => route.fulfill({ json: lead }));
    await page.goto(mobile ? "/#/settings/audit" : "/#/settings");
    if (!mobile) await page.getByRole("tab", { name: "审计记录" }).click();
    const audit = page.locator(".audit-panel");
    if (mobile) await audit.getByRole("button", { name: "筛选", exact: true }).click();
    await audit.locator(".audit-action-select .ant-select-selector").click();
    await page.locator(".ant-select-item-option-content").filter({ hasText: /^新建需求$/ }).click();
    const next = audit.locator(".ant-pagination-next button");
    await next.click();
    await expect(next).toBeDisabled();
    const recovery = audit.getByRole("link", { name: "去处理" });
    if (mobile) await audit.getByRole("button", { name: "更多字段" }).click();
    const request = page.waitForResponse(response => new URL(response.url()).pathname === `/api/leads/by-number/${lead.lead_no}`);
    await recovery.click();
    expect((await request).ok()).toBe(true);
    await expect(page.getByText(lead.lead_no, { exact: true }).last()).toBeVisible();
    if (mobile) await page.getByRole("button", { name: "返回审计记录" }).click();
    else await page.getByRole("dialog", { name: "需求详情" }).getByRole("button", { name: "关闭", exact: true }).last().click();
    await expect(recovery).toBeVisible();
    await expect(next).toBeDisabled();
    if (mobile) await audit.getByRole("button", { name: /筛选/ }).click();
    await expect(audit.locator(".audit-action-select")).toContainText("新建需求");
    if (mobile) await expect(audit.getByRole("button", { name: "收起字段" })).toBeVisible();
  });
}
