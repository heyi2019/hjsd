import { test, expect } from "@playwright/test";
import { navItem } from "../support/api-stub";

/**
 * 真前后端「联调」E2E。
 *
 * 与 smoke / role-switch（DEV 态 + page.route stub）不同：本用例**不拦截**任何
 * `/api/**`，浏览器直接打真实后端（默认 127.0.0.1:8123），验证：
 *   - 前端发出的真实请求被后端接收并返回 200；
 *   - 真实客户数据经前端渲染出现在 DOM 中。
 * DEV 态下前端自动带 `X-Dev-User: admin`，无需 UI 登录即可读到真实数据。
 *
 * 前置：后端运行在 8123（8000 被 Docker 占用）。
 */
test.describe("real frontend<->backend integration", () => {
  test("客户中心：真实 /customers 返回客户列表且渲染到表格", async ({
    page,
  }) => {
    const customersResp = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/customers" && r.request().method() === "GET",
    );

    await page.goto("/");
    await expect(navItem(page, "客户中心")).toBeVisible();
    await navItem(page, "客户中心").click();

    const resp = await customersResp;
    expect(resp.status()).toBe(200);
    const body = await resp.json();
    const customers = body.items;
    expect(Array.isArray(customers)).toBe(true);
    expect(customers.length).toBeGreaterThanOrEqual(1);

    // 取真实响应中的客户名断言渲染，避免把测试绑定到会变化的种子名称。
    expect(customers.length).toBeGreaterThan(0);
    await expect(page.getByText(customers[0].display_name).first()).toBeVisible();
  });

});

test("工作台按超期库龄和本人订单入口分别查询业务数据", async ({ page }) => {
  page.setDefaultTimeout(10000);
  await page.goto("/#/business/inventory");
  await page.getByRole("button", { name: /在途成本/ }).click();
  await expect(page.getByRole("button", { name: "清除在途成本筛选" })).toBeVisible();
  await navItem(page, "工作台").click();
  const inventory = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/stocks/inventory/ledger" && url.searchParams.get("age_gt_days") === "30";
  });
  await page.getByTestId("workbench-inventory-overdue").click();
  const result = await inventory;
  expect(result.status()).toBe(200);
  expect(new URL(result.url()).searchParams.has("nonzero_transit_cost")).toBe(false);
  await expect(page.getByRole("button", { name: "清除在途成本筛选" })).toHaveCount(0);

  await page.getByRole("tab", { name: "订单台账" }).click();
  const search = page.getByLabel("搜索订单", { exact: true });
  await search.fill("HS0099");
  await search.press("Enter");
  await navItem(page, "工作台").click();
  const queries = ["/api/orders", "/api/orders/ledger-summary"].map(path =>
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === path && url.searchParams.get("mine") === "true";
    }));
  await page.getByTestId("workbench-personal-orders").click();
  await expect(search).toHaveValue("");
  for (const response of await Promise.all(queries)) {
    expect(response.status()).toBe(200);
    expect(new URL(response.url()).searchParams.has("keyword")).toBe(false);
  }
});
