import { test, expect } from "@playwright/test";
import { navItem } from "../support/api-stub";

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
