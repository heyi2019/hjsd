import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [390]) {
  test(`月度利润构成和成交买家逐级查账（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.route("**/api/auth/me", r => r.fulfill({ json: { ...workspace["auth/me"],
      permissions: [...workspace["auth/me"].permissions, "report.pnl.read", "report.profit.read", "customer.read",
        "finance.read", "cashflow.read", "cashflow.read.studio"],
    } }));
    let from = "", month = "";
    let emptyMetrics = false;
    await page.route("**/api/reports/monthly-pnl?*", r => {
      from = new URL(r.request().url()).searchParams.get("from")!;
      month = from.slice(0, 7);
      const row = { month, recognized_income: "120", recognized_expense: "40", net_profit: "80",
        order_profit: "60", studio_other_income: "30", studio_expense: "10", studio_net: "20", operating_profit: "80" };
      return r.fulfill({ json: { items: emptyMetrics ? [{ month, operating_profit: "0" }] : [row], total: row } });
    });
    await page.route("**/api/reports/monthly-details?*", r => r.fulfill({ json: { items: [], total: "40", by_source: {} } }));
    await page.route("**/api/reports/analysis?*", r => r.fulfill({ json: { total: 0, items: [],
      buyer_months: [{ month, count: 2 }], distinct_buyers: 2 } }));
    await page.route("**/api/reports/customer-buyers?*", r => r.fulfill({ json: [
      { customer_id: 7, name: "按月买家", customer_no: "KH0007", count: 3 }, { name: null, customer_no: null, customer_id: null, count: 1 },
    ] }));
    await page.route("**/api/reports/analysis-orders?*", r => r.fulfill({ json: [{ id: 1, number: "HS0077", day: from, profit: "5" }] }));
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await page.goto("/#/operations");
    await tab("经营损益");
    if (width < 640) {
      const record = page.locator(".monthly-records .h5-record").first();
      await expect.poll(() => record.locator(".h5-record__summary > div").evaluateAll(fields =>
        fields.map(field => field.getAttribute("data-field-key")))).toEqual([
        "month", "operating_profit", "order_profit", "studio_net",
      ]);
      await record.getByRole("button", { name: "更多字段" }).click();
      await expect(record).toContainText("核算收入");
    }
    const net = page.getByRole("region", { name: "净利润趋势" });
    await net.getByRole("button", { name: "查构成" }).click();
    const parts = net.getByRole("region", { name: "净利润构成" });
    const expense = page.waitForRequest(r => r.url().includes("metric=recognized_expense"));
    await parts.getByRole("button", { name: "40.00" }).click();
    const period = new URL((await expense).url()).searchParams;
    expect(period.get("from")).toBe(from);
    await dialog.locator(".ant-modal-close").click();
    await expect(parts).toContainText("核算收入");
    await net.getByText("经营利润", { exact: true }).click();
    await expect(page.getByRole("region", { name: "经营利润构成" })).toContainText("工作室支出");
    await page.getByRole("region", { name: "经营利润趋势" }).getByText("工作室净额", { exact: true }).click();
    const studio = page.getByRole("region", { name: "工作室净额趋势" });
    await expect(studio).toContainText("20.00 元");
    for (const [metric, amount] of [["studio_other_income", "30.00"], ["studio_expense", "10.00"]]) {
      const request = page.waitForRequest(r => r.url().includes("metric=" + metric));
      await studio.getByRole("button", { name: amount }).click();
      const filter = new URL((await request).url()).searchParams;
      expect([filter.get("from"), filter.get("to")]).toEqual([from, period.get("to")]);
      await dialog.locator(".ant-modal-close").click();
      await expect(studio).toContainText(month);
    }
    await tab("业务分析");
    await tab("客户分析");
    const buyers = page.getByRole("region", { name: "月度成交买家数" });
    await expect(buyers).toContainText(month + " · 成交买家 2 人");
    await expect(buyers.getByRole("combobox")).toHaveCount(0);
    await expect(buyers.getByRole("img")).toHaveCount(0);
    const list = page.waitForRequest(r => r.url().includes("/customer-buyers?"));
    await buyers.getByRole("button", { name: "查看买家名单" }).click();
    const params = new URL((await list).url()).searchParams;
    expect([params.get("from"), params.get("to")]).toEqual([from, period.get("to")]);
    await expect(dialog).toContainText("受限客户");
    await expect(dialog.getByRole("button", { name: "1", exact: true })).toHaveCount(0);
    const buyerList = page.getByRole("dialog", { name: /成交买家$/ });
    await expect.poll(() => buyerList.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.height * 3 < innerHeight && Math.abs(rect.top + rect.bottom - innerHeight) <= 1;
    }), { timeout: 3000 }).toBe(true);
    const threshold = await buyerList.evaluate(el => el.offsetHeight * 3);
    await page.setViewportSize({ width, height: threshold });
    await expect.poll(() => buyerList.evaluate(el =>
      Math.abs(el.getBoundingClientRect().bottom - innerHeight) <= 1
    )).toBe(true);
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => buyerList.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return Math.abs(rect.top + rect.bottom - innerHeight) <= 1;
    }), { timeout: 3000 }).toBe(true);
    await expect(buyerList.locator(".ant-pagination")).toHaveCount(0);
    const orders = page.waitForRequest(r => r.url().includes("customer_id=7"));
    const entry = buyerList.getByRole("button", { name: "3", exact: true });
    await entry.click();
    expect(new URL((await orders).url()).searchParams.get("from")).toBe(from);
    const orderList = page.getByRole("dialog", { name: "按月买家 · 期内订单" });
    await expect(orderList).toContainText("HS0077");
    await expect(orderList.locator(".ant-pagination")).toHaveCount(0);
    await orderList.locator(".ant-modal-close").click();
    await expect(entry).toBeFocused();
    await buyerList.locator(".ant-modal-close").click();
    await expect(buyers).toContainText(month);
    await page.route("**/api/reports/customer-buyers?*", route => route.fulfill({ json:
      Array.from({ length: 21 }, (_, index) => ({
        customer_id: index + 1, name: "分页买家" + (index + 1), count: 1,
      })),
    }));
    await page.reload();
    await tab("业务分析");
    await tab("客户分析");
    await buyers.getByRole("button", { name: "查看买家名单" }).click();
    await expect(buyerList).toContainText("分页买家20");
    await expect.poll(() => buyerList.locator(".ant-modal-body").evaluate(el =>
      el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === "auto")).toBe(true);
    await buyerList.getByRole("button", { name: "下一页" }).click();
    await expect(buyerList).toContainText("分页买家21");
    await expect(buyerList.locator(".ant-pagination")).toBeVisible();
    await buyerList.locator(".ant-modal-close").click();
    emptyMetrics = true;
    await page.reload();
    await tab("经营损益");
    const metricSwitch = page.locator(".profit-trend .ant-segmented-item-label");
    const empty = net.getByText("所选期间暂无有效金额");
    await expect(empty).toHaveClass(width <= 640 ? "h5-period-empty" : "muted");
    await metricSwitch.getByText("核算收支", { exact: true }).click();
    const cashflowEmpty = page.getByRole("region", { name: "核算收支趋势" }).getByText("所选期间暂无核算收支");
    await expect(cashflowEmpty).toBeVisible();
    await expect(page.locator(".profit-trend .h5-period-empty")).toHaveCount(width <= 640 ? 1 : 0);
    await metricSwitch.getByText("经营利润", { exact: true }).click();
    await expect(page.getByRole("region", { name: "经营利润趋势" })).toContainText("0.00 元");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
