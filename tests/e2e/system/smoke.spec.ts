import { installUiMock } from "../support/ui-mock";
import { expect, test } from "@playwright/test";
import { NAV_LABELS, navItem } from "../support/api-stub";

test.beforeEach(installUiMock);

/**
 * 导航冒烟：验证 AppShell 在 DEV 态零登录即可挂载，主导航完整且工作台可达。
 * 其余中心的导航、页面挂载和错误检查由 navigation-leaves.spec.ts 覆盖。
 *
 * 外壳使用固定数据，多工作室切换仍走隔离库。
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

test("超级管理员可切换团队，普通管理员在电脑和手机只读查看", async ({ page }) => {
  let adminOnly = false;
  await page.route("**/api/auth/me", async route => {
    const response = await route.fetch();
    const user = await response.json();
    await route.fulfill({ response, json: { ...user, employee_code: "yy001", role: adminOnly ? "ADMIN" : user.role, team_ids: [user.team_choices?.[0]?.id ?? 1], team_choices: [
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
  async function checkTeamPosition() {
    const code = page.getByText("yy001", { exact: true });
    const team = page.getByLabel("个人名片").getByText("宜游轩", { exact: true });
    await expect(team).toBeVisible();
    const left = (await code.boundingBox())!;
    const right = (await team.boundingBox())!;
    expect(right.x).toBeGreaterThan(left.x + left.width);
    expect(Math.abs(right.y + right.height / 2 - left.y - left.height / 2)).toBeLessThan(4);
    expect(right.x + right.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await checkTeamPosition();
  adminOnly = true;
  await page.reload();
  await expect(page.getByLabel("当前团队，宜游轩")).toBeVisible();
  await checkTeamPosition();
  await expect(switcher).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/workbench");
  await expect(page.locator("header").getByLabel("当前团队，宜游轩")).toBeVisible();
  await expect(switcher).toHaveCount(0);
});
