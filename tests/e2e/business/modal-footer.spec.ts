import { captureUiResponses, installUiMock, uiOrders } from "../support/ui-mock";

import { test, expect } from "@playwright/test";
import { openBusinessAction } from "./modal-navigation";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

for (const mobile of [false, true]) {
  test.describe(mobile ? "手机业务登记" : "桌面业务登记", () => {
    test.use({ hasTouch: mobile, isMobile: mobile });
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
