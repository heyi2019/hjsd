import { expect, test } from "@playwright/test";
import { NAV_LABELS, navItem } from "../support/api-stub";

/**
 * 角色切换（DEV 态）：验证开发态角色入口存在，且预设 viewer 角色后
 * 导航依然完整、页面不白屏（权限门生效但不破坏外壳渲染）。
 *
 * 不拦截后端 API：后端不可达走 ErrorBanner 降级，恰好验证降级不破防。
 * 测试通过 localStorage key `hj.dev-user`（src/shared/api/client.ts）预设开发身份；
 * 页面只展示当前角色，不提供角色切换控件。
 */
test("DEV 态外壳可达且不白屏（角色由开发环境配置）", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  // 顶栏展示的身份文案不做断言；核心是外壳挂载、导航可达、无运行时崩溃。
  await expect(navItem(page, "工作台")).toBeVisible();
  expect(errors).toEqual([]);
});

test("预设 viewer 角色后导航仍完整可见", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem("hj.dev-user", "viewer");
  });
  await page.goto("/");

  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  for (const label of NAV_LABELS) {
    await expect(navItem(page, label)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("普通员工(employee)看不到经营中心与资金中心导航", async ({ page }) => {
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
  expect(errors).toEqual([]);
});
