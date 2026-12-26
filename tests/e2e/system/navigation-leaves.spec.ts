import { captureUiResponses, installUiMock } from "../support/ui-mock";
import { expect, test } from "@playwright/test";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

test.describe("手机浏览", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("从工作台展开消息，进入客户和资金表单后返回对应列表", { tag: "@mock-ui" }, async ({ page }) => {
    await page.goto("/#/workbench");
    await page.getByRole("button", { name: "查看全部消息" }).tap();
    await page.getByRole("button", { name: "收起消息" }).tap();
    await expect(page.getByRole("region", { name: "最新消息" })).toBeVisible();
    for (const [route, entries] of [
      ["customers", [["合作方", "新建"], ["客户需求池", "新建"]]],
      ["funds", [["总览", "划转"], ["工作室运营", "记一笔"], ["押金", "新增占用"], ["工资发放", "新增工资项目"], ["工资发放", "发薪日设置"], ["对账", "新增对账"]]],
    ] as const) {
      await page.goto("/#/" + route);
      for (const [name, action] of entries) {
        await test.step(name + action, async () => {
          const tab = page.getByRole("tab", { name, exact: true });
          await tab.tap();
          const panel = page.getByRole("tabpanel", { name, exact: true });
          await panel.getByRole("button", { name: action, exact: true }).tap();
          const dialog = page.getByRole("dialog");
          await expect(dialog).toBeVisible();
          const shortForm = ["新建", "划转", "记一笔", "新增占用"].includes(action);
          const submit = dialog.locator(".h5-form-submit");
          if (shortForm) {
            await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
            await expect(submit).toBeVisible();
            await submit.scrollIntoViewIfNeeded();
            await expect(submit).toBeInViewport({ ratio: 1 });
          }
          if (action === "划转") {
            await dialog.getByRole("button", { name: "确认划转" }).tap();
            await expect(dialog.locator(".ant-form-item-explain-error").first()).toBeVisible();
          }
          await dialog.locator(".ant-modal-close").tap();
          await expect(dialog).toBeHidden();
          await expect(tab).toHaveAttribute("aria-selected", "true");
        });
      }
    }
  });
});
