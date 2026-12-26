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

    test("分期跟进按未履约金额限制新承诺", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await page.route("**/api/installments/5/followups", route => route.fulfill({ json: [{
        id: 1, is_mine: false, employee: "甲", created_at: "2026-10-01T09:00:00",
        result: "承诺还款", note: "部分已收", promised_on: "2026-10-02", promised_amount: "80.00",
        fulfillment: { status: "已失约", remaining: "50.01", paid: "29.99", late: false },
      }] }));
      await page.goto("/#/business/collections");
      if (mobile) await page.getByRole("button", { name: uiOrders.due.contract, exact: true }).tap();
      else await page.locator("tr.ant-table-row").filter({ hasText: uiOrders.due.contract }).first()
        .locator(".ant-table-row-expand-icon").click();
      await page.getByText("催收跟进", { exact: true }).click();
      await page.getByRole("button", { name: "登记跟进" }).click();
      await page.locator(".contract-followups__form .ant-select").first().click();
      await page.locator(".ant-select-item-option-content").getByText("承诺还款", { exact: true }).or(
        page.locator(".ant-select-item-option-content").filter({ hasText: "承诺还款" })).first().click();
      await expect(page.getByText("可承诺金额 ¥149.99")).toBeVisible();
      const amount = page.getByLabel("承诺金额", { exact: true });
      await amount.fill("150");
      await expect(page.getByText("承诺金额不能超过 ¥149.99")).toBeVisible();
      await amount.fill("149.99");
      await expect(page.getByText("承诺金额不能超过 ¥149.99")).toHaveCount(0);
    });

    test("提前结清展示逐期金额和支付凭证", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const modal = await openBusinessAction(page, mobile, uiOrders, "提前结清");
      await expect(modal.getByText(/逐期记入所选账户/)).toBeVisible();
      await expect(modal.getByText("支付凭证", { exact: true }).first()).toBeVisible();
      await modal.locator("details summary").first().click();
      await expect(modal.locator("details li").first()).toContainText("第 1 期");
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
