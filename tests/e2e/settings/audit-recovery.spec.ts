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

for (const width of [1440, 390]) {
  for (const entity of ["counterparty", "deposit", "reconciliation", "transfer"] as const) {
    test(`审计原记录按完整编号定位（${entity}，${width}）`, { tag: ["@mock-ui", "@v-settings-audit"] }, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const party = uiContacts.party;
      const recordNo = { counterparty: party.counterparty_no, deposit: "17", reconciliation: "23", transfer: "TRF-AB012345678901234567" }[entity];
      const path = { counterparty: `/api/counterparties/by-number/${recordNo}`, deposit: "/api/deposits/page", reconciliation: "/api/reconciliations/page", transfer: "/api/cashflows" }[entity];
      const match = (url: URL) => url.pathname === path && (entity === "counterparty" ||
        url.searchParams.get(entity === "transfer" ? "keyword" : "record_id") === recordNo);
      await page.route(/\/api\/audit-logs(?:\?|$)/, route => route.fulfill({ json: { total: 1, items: [{
        id: 1, entity_type: entity, entity_id: recordNo, action: "LEAD_CREATE", occurred_at: "2026-12-06T10:00:00",
      }] } }));
      const records = {
        deposit: [{ id: 17, pool_id: 1, counterparty_no: "HB0017", ledger_type: "BUSINESS",
          paid_amount: "40.00", returned_amount: "0.00", remaining_amount: "40.00", paid_on: "2026-12-06",
          status: "HOLD", available_actions: [] }],
        reconciliation: [{ id: 23, pool_id: 1, account_label: "审计对应对账账户", reconciled_on: "2026-12-06",
          system_balance: "40.00", statement_balance: "39.00", difference: "-1.00", status: "OPEN" }],
        transfer: [{ id: 31, pool_id: 1, flow_no: "ZC00031", occurred_on: "2026-12-06",
          direction: "OUT", amount: "40.00", category: "TRANSFER", source_type: "TRANSFER", source_id: recordNo, ledger_type: "BUSINESS" }],
      };
      const rows = entity === "counterparty" ? [] : records[entity];
      await page.route(url => match(url), route => route.fulfill({ json: entity === "counterparty" ? party : {
        items: rows, total: rows.length, limit: 10, offset: 0, total_in: "0.00", total_out: "40.00",
      } }));
      await page.goto(width === 390 ? "/#/settings/audit" : "/#/settings");
      if (width === 1440) await page.getByRole("tab", { name: "审计记录" }).click();
      else await page.getByRole("button", { name: "更多字段", exact: true }).click();
      const response = page.waitForResponse(res => match(new URL(res.url())));
      await page.getByRole("link", { name: "去处理" }).click();
      expect((await response).ok()).toBe(true);
      const text = { counterparty: party.display_name, deposit: "HB0017", reconciliation: "审计对应对账账户", transfer: "ZC00031" }[entity];
      const region = entity === "counterparty" && width === 1440 ? page.getByRole("dialog") :
        entity === "reconciliation" ? page.locator(".reconciliation-panel") : page.locator("main");
      await expect(region.getByText(text, { exact: true }).first()).toBeVisible();
      if (entity === "counterparty" && width === 1440) {
        await expect(page.getByRole("dialog", { name: /合作方档案/ })).toBeVisible();
        await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "返回审计记录", exact: true }).click();
      }
      await expect(page.getByRole("link", { name: "去处理" })).toBeVisible();
    });
  }
}
