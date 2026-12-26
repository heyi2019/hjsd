import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";

test.beforeEach(installUiMock);

for (const width of [390]) {
  test(`资金流水打开订单后保留账户范围（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route("**/api/cashflows?*", route => route.fulfill({ json: {
      total: 1, items: [{ id: 101, flow_no: "ZC00101", pool_id: 1, order_id: 11, order_no: "HS0011",
        direction: "OUT", amount: "12.00", occurred_on: "2026-12-21", category: "BUY", ledger_type: "BUSINESS" }],
      total_in: "0.00", total_out: "12.00", count_in: 0, count_out: 1,
    } }));
    await page.goto("/#/funds?tab=cashflows&detail=account&as_of=2026-12-23&pool_id=1");
    const scopeUrl = page.url();
    const entry = page.getByRole(width === 390 ? "link" : "button", { name: "HS0011", exact: true });
    await entry.click();
    if (width === 390) await page.getByRole("button", { name: "返回资金明细" }).click();
    else await page.getByRole("dialog", { name: "订单详情" }).locator(".ant-modal-close").click();
    await expect(page).toHaveURL(scopeUrl);
    await expect(entry).toBeFocused();
    await expect(page.locator(".finance-detail-context")).toContainText("截至 2026-12-23");
  });
}
