import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { NAV_LABELS, navItem } from "../../support/api-stub";

/**
 * 角色切换（DEV 态）：验证开发态角色入口存在，且预设 viewer 角色后
 * 导航依然完整、页面不白屏（权限门生效但不破坏外壳渲染）。
 *
 * 不拦截后端 API：后端不可达走 ErrorBanner 降级，恰好验证降级不破防。
 * 测试通过 localStorage key `hj.dev-user`（src/shared/api/client.ts）预设开发身份；
 * 页面只展示当前角色，不提供角色切换控件。
 */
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
  await expect(page.getByTestId("workbench-personal-orders")).toHaveAttribute("role", "button");
  const customers = page.getByTestId("workbench-personal-customers");
  await expect(customers).toContainText("-");
  await expect(customers).not.toHaveAttribute("role", "button");
  expect(errors).toEqual([]);
});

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

async function commissionOnly(page: Page, info: TestInfo) {
  // 只在当前浏览器模拟独立报表权限，避免改动其他并行用例使用的角色。
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "viewer"));
  await page.route("**/api/auth/me*", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), permissions: ["report.read"] } });
  });
  const requested: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/reports/")) requested.push(path);
  });
  const loaded = page.waitForResponse(response => response.url().includes("/api/reports/commission"));
  await page.goto("/#/operations");
  await expect(page.getByRole("tab", { name: "分润对账" })).toBeVisible();
  const report = await loaded;
  expect(report.status()).toBe(200);
  expect(new URL(report.url()).searchParams.get("mine")).toBe("true");
  await expect(page.getByRole("tab", { name: /经营总览|业务分析|资金与库存|订单利润/ })).toHaveCount(0);
  expect([...new Set(requested)]).toEqual(["/api/reports/commission"]);
  await page.screenshot({ path: info.outputPath("commission-only.png") });
}

test("电脑端仅有报表权限时只请求分润对账", async ({ page }, info) => {
  await commissionOnly(page, info);
});

test.describe("手机按角色访问业务入口", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("手机仅有报表权限时只请求分润对账", async ({ page }, info) => {
    await commissionOnly(page, info);
  });

  test("普通员工从工作台进入业务、客户和个人中心", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("hj.dev-user", "employee"));
    await page.goto("/#/workbench");
    const nav = page.getByRole("navigation", { name: "主导航" });
    await nav.getByRole("button", { name: "业务", exact: true }).tap();
    await expect(page.getByRole("tab", { name: "库存中心" })).toBeVisible();
    await nav.getByRole("button", { name: "客户", exact: true }).tap();
    await expect(page.getByRole("tab", { name: "客户档案" })).toBeVisible();
    await expect(nav.getByRole("button", { name: "资金", exact: true })).toHaveCount(0);
    await nav.getByRole("button", { name: "我的", exact: true }).tap();
    await expect(page.getByRole("link", { name: "用户中心" })).toBeVisible();
    await expect(page.getByRole("link", { name: "经营中心" })).toHaveCount(0);
  });

  test("只读人员从资金总览进入个人中心并查看经营报表", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("hj.dev-user", "viewer"));
    await page.goto("/#/funds");
    await expect(page.getByRole("tab", { name: "总览" })).toBeVisible();
    await expect(page.getByRole("button", { name: "划转", exact: true })).toHaveCount(0);
    await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "我的", exact: true }).tap();
    await page.getByRole("link", { name: "经营中心" }).tap();
    await expect(page.getByRole("tab", { name: "经营总览" })).toBeVisible();
    await page.getByRole("button", { name: "返回我的" }).tap();
    await expect(page).toHaveURL(/#\/me$/);
  });
});
