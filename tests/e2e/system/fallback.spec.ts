import { handleWorkspaceChoice } from "../support/default-workspace";
import { navItem } from "../support/api-stub";
import { expect, test } from "@playwright/test";

/**
 * 降级验证：主动中断 API 请求，验证后端不可达时页面显示错误且外壳不白屏。
 *
 * 前端对 API 失败的处理是落到 ErrorBanner / .ant-alert（已由组件测试覆盖），
 * 而非抛 React render error。测试通过开发态会话进入页面，覆盖断网后的渲染。
 */
test("后端不可达时页面仍渲染外壳、不白屏", async ({ page, request }) => {
  await handleWorkspaceChoice(page, request);
  const errors: string[] = [];
  const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("requestfailed", (request) => failed.push(request.url()));
  let offline = true;
  await page.route("**/api/**", (route) => offline ? route.abort("failed") : route.continue());

  await page.goto("/");

  // 首次认证失败时不能猜测权限，提示用户并允许恢复连接后重试。
  await expect(page.getByText("无法读取当前账号权限，请重试。")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  await expect(navItem(page, "工作台")).toBeVisible();
  offline = true;
  await expect.poll(() => failed.some((url) => new URL(url).pathname.startsWith("/api/")), { timeout: 3000 }).toBe(true);

  // 同一断网会话继续检查资金中心的接口降级。
  await navItem(page, "资金中心").click();
  await expect(navItem(page, "资金中心")).toHaveAttribute("aria-current", "page");
  // 资金中心已改调 /api/finance/overview 读取账户与余额；盯接口降级不能停留在旧的 /pools。
  await expect.poll(() => failed.some((url) => new URL(url).pathname === "/api/finance/overview"), { timeout: 3000 }).toBe(true);
  await expect(page.getByRole("alert").filter({ hasText: "/api/finance/overview" })).toBeVisible();

  // 主内容区可见：证明即便 pools/funds 接口失败，页面仍挂载而非崩溃。
  await expect(page.locator("main, .app-main, [class*='content']").first()).toBeVisible();
  expect(errors).toEqual([]);
});
