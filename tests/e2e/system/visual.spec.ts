import { captureUiResponses, installUiMock } from "../support/ui-mock";

import { expect, test, type Page } from "@playwright/test";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

async function expectOrderRecovery(page: Page) {
  let staleResource = true;
  await page.route(/\/assets\/CreateBusinessModal-[^/]+\.js(?:\?.*)?$/, async (route) => {
    if (!staleResource) return route.continue();
    await route.fulfill({
      status: 404,
      contentType: "text/plain",
      headers: { "cache-control": "no-store" },
      body: "Not found",
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /自营·回收/ }).tap();
  const error = page.getByRole("alert").filter({ hasText: "表单加载失败" });
  await expect(error).toBeVisible();
  await expect(page.getByRole("button", { name: /代挂/ })).toBeVisible();
  staleResource = false;
  await error.getByRole("button", { name: "重试加载" }).tap();
  const recovered = page.getByRole("dialog", { name: "新建回收订单" });
  await expect(recovered).toBeVisible();
  await recovered.locator(".ant-modal-close").tap();
  await expect(recovered).toBeHidden();
  for (const [entry, title] of [
    ["自营·回收", "新建回收订单"],
    ["提号", "新建提号订单"],
    ["代挂", "新建代挂订单"],
  ]) {
    await page.getByRole("button", { name: new RegExp(entry) }).tap();
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await dialog.locator(".ant-modal-close").tap();
    await expect(dialog).toBeHidden();
  }
  await expect(page.getByRole("button", { name: /代挂/ })).toBeVisible();
}

test.describe("手机导航", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  test("手机更新缺失的建单资源后逐项打开和关闭三个建单入口", { tag: "@mock-ui" }, async ({ page }) => {
    await expectOrderRecovery(page);
  });

  test("手机重新加载并浏览库存、客户和资金中心的默认页签", { tag: "@mock-ui" }, async ({ page }) => {
    for (const [path, chunk, tab, missing] of [
      ["business/inventory", "OrdersPage", "库存中心", false],
      ["customers", "CustomersPage", "客户档案", true],
      ["funds", "FinancePage", "总览", true],
    ] as const) {
      const targetPage = await page.context().newPage();
      let stale = true;
      let intercepted = false;
      const resource = new RegExp(`/assets/${chunk}-[^/]+\\.js(?:\\?.*)?$`);
      await targetPage.route(resource, async (route) => {
        if (!stale) return route.continue();
        intercepted = true;
        await route.fulfill({
          status: missing ? 404 : 200,
          contentType: missing ? "text/plain" : "text/html",
          headers: { "cache-control": "no-store" },
          body: missing ? "Not found" : "<!doctype html><title>过期资源</title>",
        });
      });
      await targetPage.goto(`/#/${path}`);
      const error = targetPage.getByRole("alert").filter({ hasText: "页面渲染出错" });
      await expect(error).toBeVisible();
      expect(intercepted).toBe(true);
      stale = false;
      await Promise.all([targetPage.waitForEvent("load"), error.getByRole("button", { name: "重新加载" }).tap()]);
      await expect(targetPage.getByRole("tab", { name: tab, exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(targetPage.getByRole("tabpanel", { name: tab, exact: true })).toBeVisible();
      await targetPage.close();
    }
  });
});
