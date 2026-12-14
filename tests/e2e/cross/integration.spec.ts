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
  const overdueCard = page.getByTestId("workbench-inventory-overdue").and(page.getByRole("button"));
  await expect(overdueCard).toBeVisible();
  const inventory = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/stocks/inventory/ledger" && url.searchParams.get("age_gt_days") === "30";
  });
  await overdueCard.click();
  const result = await inventory;
  expect(result.status()).toBe(200);
  expect(new URL(result.url()).searchParams.has("nonzero_transit_cost")).toBe(false);
  await expect(page.getByRole("button", { name: "清除在途成本筛选" })).toHaveCount(0);

  await page.getByRole("tab", { name: "订单台账" }).click();
  const search = page.getByLabel("搜索订单", { exact: true });
  await search.fill("HS0099");
  await search.press("Enter");
  await navItem(page, "工作台").click();
  const personalOrdersCard = page.getByTestId("workbench-personal-orders").and(page.getByRole("button"));
  await expect(personalOrdersCard).toBeVisible();
  const queries = ["/api/orders", "/api/orders/ledger-summary"].map(path =>
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === path && url.searchParams.get("mine") === "true";
    }));
  await personalOrdersCard.click();
  await expect(search).toHaveValue("");
  for (const response of await Promise.all(queries)) {
    expect(response.status()).toBe(200);
    expect(new URL(response.url()).searchParams.has("keyword")).toBe(false);
  }
});

test("工作台查看全部库存和全部期间订单时显示完整列表", async ({ page }) => {
  await page.goto("/#/business/inventory");
  await page.getByRole("button", { name: /在途成本/ }).click();
  const costFilter = page.getByRole("button", { name: "清除在途成本筛选" });
  await expect(costFilter).toBeVisible();
  await navItem(page, "工作台").click();
  await page.getByRole("button", { name: /^在库账号/ }).click();
  await expect(page.getByRole("button", { name: /在途成本/ }).first()).toBeVisible();
  await expect(costFilter).toHaveCount(0, { timeout: 3000 });

  await page.getByRole("tab", { name: "订单台账" }).click();
  const search = page.getByLabel("搜索订单", { exact: true });
  await search.fill("HS0099");
  await search.press("Enter");
  await navItem(page, "工作台").click();
  await page.locator(".workbench-summary").getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: /^订单总量/ }).click();
  await expect(search).toBeVisible();
  await expect(search).toHaveValue("");
});

test("工作台我的客户按订单期间查询档案和新增统计", async ({ page }) => {
  page.setDefaultTimeout(10000);
  await page.goto("/#/customers");
  const search = page.getByRole("searchbox", { name: "搜索客户", exact: true });
  await search.fill("客户筛选");
  await search.press("Enter");
  await navItem(page, "工作台").click();
  const responses = ["/api/customers", "/api/customers/summary"].map(path =>
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === path && url.searchParams.get("mine_orders") === "true";
    }, { timeout: 10000 }));
  await page.getByRole("button", { name: /^我的当期客户数/ }).click();
  const results = await Promise.all(responses);
  const entry = new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
  for (const result of results) {
    expect(result.status()).toBe(200);
    const query = new URL(result.url()).searchParams;
    expect(query.has("keyword")).toBe(false);
    expect(query.has("created_from")).toBe(false);
    expect(query.has("created_to")).toBe(false);
    for (const key of ["trade_date_from", "trade_date_to"]) {
      expect(query.get(key)).toBeTruthy();
      expect(query.get(key)).toBe(entry.get(key));
    }
  }
  await expect(search).toHaveValue("");
});
