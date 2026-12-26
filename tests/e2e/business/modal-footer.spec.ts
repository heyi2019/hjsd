import { captureUiResponses, installUiMock, uiOrders } from "../support/ui-mock";

import { test, expect } from "@playwright/test";
import { openBusinessAction } from "./modal-navigation";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

for (const mobile of [false, true]) {
  test.describe(mobile ? "手机业务登记" : "桌面业务登记", () => {
    test.use({ hasTouch: mobile, isMobile: mobile });
    test("分期售出试算随期数更新并保留手填金额", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await page.route("**/api/installments/plan", route => {
        const { periods, per_period } = route.request().postDataJSON();
        return route.fulfill({ json: {
          periods, principal: "120.00", total_schedule_amount: "120.00", per_period_matches: true,
          per_period: per_period ?? (periods === 1 ? "120.00" : "60.00"),
          last_period: periods === 1 ? "120.00" : "60.00", per_period_service_fee: "0.00",
        } });
      });
      const sale = await openBusinessAction(page, mobile, uiOrders, "售出");
      await sale.getByLabel("售出金额", { exact: true }).fill("120");
      await sale.getByText("分期付款", { exact: true }).click();
      const count = sale.getByLabel("分期期数", { exact: true });
      const amount = sale.getByLabel("每期金额", { exact: true });
      await expect(amount).toHaveValue("120.00");
      await count.fill("121");
      await expect(sale.getByText("分期期数必须为 1 至 120 的整数")).toBeVisible();
      await count.fill("2");
      await expect(amount).toHaveValue("60.00");
      await amount.fill("61");
      const request = page.waitForRequest(r => r.url().endsWith("/installments/plan") && r.postDataJSON().periods === 1);
      await count.fill("1");
      expect((await request).postDataJSON().per_period).toMatch(/^61(\.00)?$/);
      await expect(amount).toHaveValue(/^61(\.00)?$/);
    });

    test("收款后合约退出筛选时回到原列表", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      let paid = false;
      await page.route(/\/api\/installments(?:\?|$)/, route => paid
        ? route.fulfill({ json: { items: [], total: 0 } }) : route.fallback());
      await page.route("**/api/installments/5/payments", route => {
        paid = true;
        return route.fulfill({ json: { installment: { id: 5 }, schedule: { id: 1 } } });
      });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "登记收款");
      await dialog.getByLabel("本次实收").fill("200");
      const posted = page.waitForResponse(response => response.url().endsWith("/installments/5/payments"));
      await dialog.getByRole("button", { name: "确认收款" }).click();
      await posted;
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("dialog", { name: "合约详情" })).toBeHidden();
      await expect(page.getByRole("tab", { name: "分期与回款" })).toHaveAttribute("aria-selected", "true");
    });
  });
}
