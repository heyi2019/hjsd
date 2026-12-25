import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440, 390, 320]) {
  test(`经营中心按库存、个人业务和亏损查单并核对月度投资流水（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...workspace["auth/me"], permissions: [...workspace["auth/me"].permissions, "inventory.read", "report.profit.read",
        "report.performance.read", "investment.read", "cashflow.read.studio", "report.pnl.read"],
    } }));
    const entry = { id: 1, number: "HS0301", day: "2026-10-04", days: 42, cost: "9876543.21", income: "30.00", profit: "-21.00" };
    await page.route("**/api/reports/analysis?*", route => {
      const person = new URL(route.request().url()).searchParams.get("dimension") === "performance";
      return route.fulfill({ json: { total: 1, items: [{
        key: person ? "7:HS" : "sample", name: person ? "小轩" : "sample", kind: person ? "HS" : null, count: 1,
        days: "42", overdue: 1, profit: "-21.00", income: "30.00", cost: "9876543.21", losses: 1, average: "-21.00", rate: "-70.00",
      }] } });
    });
    await page.route("**/api/reports/analysis-orders?*", route => route.fulfill({ json: [entry] }));
    await page.route("**/api/reports/performance-orders?*", route => route.fulfill({ json: { total: 1, items: [{
      order_id: 1, order_no: entry.number, day: entry.day, rate: "30", staff_rate: "60", profit: "-42", performance: "-21",
    }] } }));
    await page.route(/\/api\/reports\/investment(?:\?|$)/, route => route.fulfill({ json: {
      items: [{ month: new URL(route.request().url()).searchParams.get("from")?.slice(0, 7) ?? "2026-10", investment: "61.00", withdrawal: "15.00", operating_profit: "29.00" }],
      total: { investment: "61.00", withdrawal: "15.00", operating_profit: "29.00" },
    } }));
    await page.route("**/api/reports/investment-flows?*", route => route.fulfill({ json: [
      { id: 1, number: "SR00061", day: entry.day, amount: "61.00" },
    ] }));
    if (width === 320) await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.goto("/#/operations");
    if (width === 320) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
    await tab("资金与库存");
    await tab("库存分析");
    await button("全部").click();
    for (const [label, overdue] of [["9,876,543.21", "false"], ["1", "true"]]) {
      const request = page.waitForRequest(req => req.url().includes("/analysis-orders?") && new URL(req.url()).searchParams.get("overdue") === overdue);
      const trigger = button(label);
      if (width <= 390) {
        const box = await trigger.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(36);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
        expect(await trigger.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await trigger.click();
      expect(new URL((await request).url()).searchParams.get("group")).toBe("sample");
      await expect(page.getByRole("dialog")).toContainText(entry.number);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.getByRole("dialog").locator(".ant-modal-close").click();
      await expect(trigger).toBeVisible();
    }
    await tab("人员业绩");
    await tab("业绩明细");
    const orders = page.waitForRequest(req => req.url().includes("/performance-orders?"));
    await button(/小轩/).click();
    const params = new URL((await orders).url()).searchParams;
    expect([params.get("user_id"), params.get("order_type")]).toEqual(["7", "HS"]);
    await expect(page.getByRole("dialog")).toContainText(entry.number);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await tab("资金与库存");
    await tab("亏损分析");
    await button("-21.00").click();
    await expect(page.getByRole("dialog")).toContainText(entry.number);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await tab("投资与收益");
    const flows = page.waitForRequest(req => req.url().includes("/investment-flows?"));
    await button("61.00").click();
    const period = new URL((await flows).url()).searchParams;
    expect([period.get("from"), period.get("to"), period.get("direction")]).toEqual(["2026-10-01", "2026-10-31", "IN"]);
    await expect(page.getByRole("dialog")).toContainText("SR00061");
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    const current = page.waitForRequest(req => /\/reports\/investment\?/.test(req.url()));
    await button("本期").click();
    const from = new URL((await current).url()).searchParams.get("from")!;
    const until = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const withdrawal = page.waitForRequest(req => req.url().includes("/investment-flows?"));
    await button("15.00").click();
    const selected = new URL((await withdrawal).url()).searchParams;
    expect([selected.get("from"), selected.get("to"), selected.get("direction")]).toEqual([from, until, "OUT"]);
    await page.getByRole("dialog").locator(".ant-modal-close").click();
    await button("29.00").click();
    await button("返回投资与收益").click();
    await expect(button("61.00")).toBeVisible();
  });
}
