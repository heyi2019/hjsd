import { expect, test } from "@playwright/test";
import { NAV_LABELS, navItem } from "../support/api-stub";

/**
 * 导航冒烟：验证 AppShell 在 DEV 态零登录即可挂载，主导航完整且工作台可达。
 * 其余中心的导航、页面挂载和错误检查由 navigation-leaves.spec.ts 覆盖。
 *
 * 不拦截后端 API（与 fallback 一致）：后端不可达时前端走 ErrorBanner 降级、
 * 不抛错，恰好验证「生产态后端抖动也不白屏」。各页面的数据渲染逻辑已由
 * 组件测试（vitest）覆盖，E2E 只守「外壳 + 导航」这条主干。
 */
test("AppShell 渲染且 6 个导航入口齐全", { tag: "@core" }, async ({ page }) => {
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

test("多工作室账号直接进入工作台，电脑和手机均可手动切换", async ({ page }) => {
  await page.route("**/api/auth/me", async route => {
    const response = await route.fetch();
    const user = await response.json();
    await route.fulfill({ response, json: { ...user, team_ids: [user.team_choices?.[0]?.id ?? 1], team_choices: [
      { id: 999999, name: "测试工作室" }, { id: user.team_choices?.[0]?.id ?? 1, name: "宜游轩" },
    ] } });
  });
  await page.goto("/#/workbench");
  const switcher = page.getByRole("button", { name: "切换工作室，当前宜游轩" });
  await expect(switcher).toBeVisible();
  await expect(page.getByText("选择工作室", { exact: true })).toHaveCount(0);
  await switcher.click();
  await page.getByText("测试工作室", { exact: true }).click();
  await page.getByRole("button", { name: /取\s*消/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/me");
  await expect(page.getByRole("region", { name: "我的", exact: true }).getByRole("button", { name: "切换工作室，当前宜游轩" })).toBeVisible();
});
