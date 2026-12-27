import { expect, test } from "@playwright/test";
import { navItem } from "../../support/api-stub";

test("普通员工(employee)看不到经营中心与资金中心导航", { tag: "@core" }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem("hj.dev-user", "employee");
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  // 先等员工工作台和可用导航渲染，再验证受限入口，防止空页面误通过。
  await Promise.all([
    expect(page.getByTestId("workbench-personal-customers")).toHaveAttribute("role", "button"),
    ...["工作台", "业务中心", "客户中心"].map(label => expect(navItem(page, label)).toBeVisible()),
  ]);
  await expect(page.locator(".nav-item", { hasText: /^(经营中心|资金中心)$/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
