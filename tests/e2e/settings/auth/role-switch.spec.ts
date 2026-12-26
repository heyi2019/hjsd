import { expect, test } from "@playwright/test";
import { navItem } from "../../support/api-stub";

test("普通员工(employee)看不到经营中心与资金中心导航", { tag: "@core" }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem("hj.dev-user", "employee");
  });
  await page.goto("/");

  // 经营中心(report.read)、资金中心(finance.read) 对仅业务录入的普通员工隐藏。
  await expect(page.locator(".nav-item", { hasText: /^经营中心$/ })).toHaveCount(0);
  await expect(page.locator(".nav-item", { hasText: /^资金中心$/ })).toHaveCount(0);
  // 业务录入相关入口仍可见。
  await expect(navItem(page, "工作台")).toBeVisible();
  await expect(navItem(page, "业务中心")).toBeVisible();
  await expect(navItem(page, "客户中心")).toBeVisible();
  await expect(page.getByTestId("workbench-personal-customers")).toHaveAttribute("role", "button");
  expect(errors).toEqual([]);
});
