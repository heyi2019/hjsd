import { installUiMock } from "../support/ui-mock";
import { navItem } from "../support/api-stub";
import { expect, test } from "@playwright/test";

test.beforeEach(installUiMock);

/**
 * 降级验证：主动中断 API 请求，验证后端不可达时页面显示错误且外壳不白屏。
 *
 * 前端对 API 失败的处理是落到 ErrorBanner / .ant-alert（已由组件测试覆盖），
 * 而非抛 React render error。测试通过开发态会话进入页面，覆盖断网后的渲染。
 */
test("后端不可达时页面仍渲染外壳、不白屏", { tag: "@mock-ui" }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const failedRequest = (path: string) => page.waitForEvent("requestfailed", {
    predicate: request => new URL(request.url()).pathname === path,
  });
  let offline = true;
  await page.route("**/api/**", (route) => offline ? route.abort("failed") : route.fallback());

  await Promise.all([failedRequest("/api/auth/me"), page.goto("/")]);

  // 首次认证失败时不能猜测权限，提示用户并允许恢复连接后重试。
  await expect(page.getByText("无法读取当前账号权限，请重试。")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  await expect(navItem(page, "工作台")).toBeVisible();
  offline = true;

  // 同一断网会话继续检查资金中心的接口降级。
  await Promise.all([failedRequest("/api/finance/overview"), navItem(page, "资金中心").click()]);
  await expect(navItem(page, "资金中心")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("alert").filter({ hasText: "/api/finance/overview" })).toBeVisible();

  // 主内容区可见：证明即便 pools/funds 接口失败，页面仍挂载而非崩溃。
  await expect(page.locator("main, .app-main, [class*='content']").first()).toBeVisible();
  expect(errors).toEqual([]);
});
