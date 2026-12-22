import { test, expect } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440, 390, 320]) {
  test(`月表显示投资与收益，注资和提取分别锁定科目（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const user = workspace["auth/me"];
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...user, permissions: [...user.permissions, "studio.create", "studio.invest", "studio.withdraw"],
    } }));
    const total = { investment: "300.00", withdrawal: "20.00", operating_profit: "-5.00" };
    await page.route("**/api/reports/investment*", route => route.fulfill({ json: {
      items: [{ month: "2026-10", ...total }], total,
    } }));
    await page.goto("/#/operations");
    const investment = page.getByRole("tab", { name: "投资与收益" });
    const people = page.getByRole("tab", { name: "人员业绩" });
    await expect(people).toBeInViewport({ ratio: 1 });
    await expect(investment).toBeInViewport({ ratio: 1 });
    const tabBox = (tab: typeof people) => tab.locator("..").boundingBox();
    const [left, right] = await Promise.all([tabBox(people), tabBox(investment)]);
    expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width - 1);
    if (width <= 640) expect(right!.height).toBeGreaterThanOrEqual(36);
    await investment.click();
    await expect(investment).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("2026-10", { exact: true }).first()).toBeVisible();
    if (width > 640) {
      const stats = page.getByRole("tabpanel", { name: "投资与收益" }).locator(".ui-stat-row");
      const gap = await stats.evaluate(row => ({
        actual: row.nextElementSibling!.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
        expected: parseFloat(getComputedStyle(row.parentElement!).rowGap),
      }));
      expect(gap.actual).toBeGreaterThan(0);
      expect(gap.actual).toBeCloseTo(gap.expected, 0);
      test.info().annotations.push({ type: "PC 统计卡与月表间距", description: String(gap.actual) + "px" });
    }
    for (const [action, category] of [["注资", "投资款"], ["提取利润", "利润提取"]]) {
      await page.getByRole("button", { name: action, exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByLabel("科目").locator("xpath=ancestor::*[contains(@class,'ant-select-disabled')][1]")).toContainText(category);
      const fields = await dialog.locator(".ant-form-item:visible .ant-form-item-label label").allTextContents();
      expect(fields.slice(0, 2)).toEqual(["资金账户", "支付凭证"]);
      expect(fields.at(-1)).toBe("操作人");
      await dialog.locator(".ant-modal-close").click();
      await expect(dialog).toBeHidden();
    }
  });
}
