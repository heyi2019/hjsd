import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";

test.beforeEach(installUiMock);
for (const width of [1440, 390]) {
  test(`订单台账保留单边交易日期（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const query = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === "/api/orders" && url.searchParams.has("limit");
    });
    await page.goto("/#/business/ledger?filters=all&trade_date_from=2026-10-03");
    expect(new URL((await query).url()).searchParams.get("trade_date_from")).toBe("2026-10-03");
    await expect(page.getByText("交易日期 2026-10-03 起", { exact: true })).toBeAttached();
  });

  test(`经营总览查单后恢复期间和原入口（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route("**/api/reports/data-center*", route => route.fulfill({ json: { order_count: 3, active_order_count: 1 } }));
    await page.goto("/#/operations");
    const previous = page.getByRole("button", { name: "上期", exact: true });
    await previous.click();
    const card = page.getByRole("button", { name: /订单总数.*3/ });
    const orders = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === "/api/orders" && url.searchParams.has("trade_date_from") && url.searchParams.has("limit");
    });
    await card.click();
    const request = new URL((await orders).url());
    expect(request.searchParams.has("trade_date_to")).toBe(true);
    await page.getByRole("button", { name: "返回经营总览", exact: true }).click();
    await expect(previous).toHaveAttribute("aria-pressed", "true");
    await expect(card).toBeFocused();
  });
}

for (const width of [1440, 390]) {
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

for (const width of [1440, 390]) {
  test(`业务三页签共享搜索并保留刷新落点（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/business/ledger");
    const order = page.getByRole("searchbox", { name: "搜索订单" });
    const request = page.waitForRequest(req => {
      const url = new URL(req.url());
      return url.pathname === "/api/orders" && url.searchParams.get("keyword") === "CUS0099";
    });
    await order.fill("CUS0099");
    await request;
    await page.getByRole("tab", { name: "库存中心", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "搜索库存账号" })).toHaveValue("CUS0099");
    await page.getByRole("tab", { name: "分期与回款", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "搜索分期合约" })).toHaveValue("CUS0099");
    await page.reload();
    await expect(page.getByRole("tab", { name: "分期与回款", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("searchbox", { name: "搜索分期合约" })).toHaveValue("CUS0099");
    await page.getByRole("tab", { name: "订单台账", exact: true }).click();
    await expect(order).toHaveValue("CUS0099");
    await page.reload();
    await expect(order).toHaveValue("CUS0099");
    await order.fill("HS0011");
    await order.press("Enter");
    if (width === 390) {
      await page.locator(".orders-ledger-panel").getByRole("button").filter({ hasText: "HS0011" }).first().click();
      await page.getByRole("button", { name: "返回订单列表" }).click();
      await expect(order).toHaveValue("HS0011");
    }
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("tab", { name: "资金明细", exact: true })).toHaveAttribute("aria-selected", "true");
  });
}
