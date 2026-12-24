import { test, expect } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";
import workspace from "../../fixtures/shared/ui/workspace.json";

test.beforeEach(installUiMock);

for (const width of [1440, 390, 320]) {
  test(`月表显示投资与收益，注资和提取分别锁定科目（${width}）`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const user = workspace["auth/me"];
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...user, permissions: [...user.permissions, "investment.read", "studio.invest", "studio.withdraw"],
    } }));
    const total = { investment: "300.00", withdrawal: "20.00", operating_profit: "-5.00" };
    await page.route("**/api/reports/investment*", route => route.fulfill({ json: {
      items: [{ month: "2026-10", ...total }], total,
    } }));
    await page.goto("/#/operations");
    const investment = page.getByRole("tab", { name: "投资与收益" });
    const people = page.getByRole("tab", { name: "人员业绩" });
    // Chromium 对完整可见的分数像素标签可能返回 0.99999988。
    const fullyVisible = 1 - 1e-6;
    await expect(people).toBeInViewport({ ratio: fullyVisible });
    await expect(investment).toBeInViewport({ ratio: fullyVisible });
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
      expect(fields[0]).toBe("资金账户");
      expect(fields.slice(-2)).toEqual(["操作人", "支付凭证"]);
      await expect(dialog.locator(".fund-proof-upload")).toBeVisible();
      await dialog.locator(".ant-modal-close").click();
      await expect(dialog).toBeHidden();
    }
  });
}

for (const grant of ["investment.read", "studio.invest", "studio.withdraw"]) {
  test(`投资与收益单独授权 ${grant}`, { tag: "@mock-ui" }, async ({ page }) => {
    await page.route("**/api/auth/me", route => route.fulfill({ json: {
      ...workspace["auth/me"], permissions: [grant],
    } }));
    let reads = 0;
    await page.route("**/api/reports/investment*", route => {
      reads++;
      return route.fulfill({ json: { items: [], total: { investment: "0", operating_profit: "0", withdrawal: "0" } } });
    });
    await page.goto("/#/operations");
    await expect(page.getByRole("tab", { name: "投资与收益" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "经营总览" })).toHaveCount(0);
    const read = grant === "investment.read";
    await expect(page.getByRole("heading", { name: "月度投资与收益" })).toHaveCount(read ? 1 : 0);
    for (const [code, label] of [["studio.invest", "注资"], ["studio.withdraw", "提取利润"]]) {
      const button = page.getByRole("button", { name: label, exact: true });
      await expect(button).toHaveCount(grant === code ? 1 : 0);
      if (grant === code) {
        await button.click();
        await expect(page.getByRole("dialog").getByRole("button", { name: "登记入账" })).toBeEnabled();
      }
    }
    if (read) await expect.poll(() => reads).toBeGreaterThan(0);
    else expect(reads).toBe(0);
  });
}
