import { installUiMock } from "../support/ui-mock";
import { expect, test } from "@playwright/test";
import { NAV_LABELS, navItem } from "../support/api-stub";

test.beforeEach(installUiMock);

/**
 * 导航冒烟：验证 AppShell 在 DEV 态零登录即可挂载，主导航完整且工作台可达。
 */
test("AppShell 渲染且 6 个导航入口齐全", { tag: ["@core", "@mock-ui"] }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();

  for (const label of NAV_LABELS) {
    await expect(navItem(page, label)).toBeVisible();
  }

  const workbench = navItem(page, "工作台");
  await workbench.click();
  await expect(workbench).toHaveAttribute("aria-current", "page");
  await expect(page.locator("main, .app-main, [class*='content']").first()).toBeVisible();
  expect(errors).toEqual([]);
});
