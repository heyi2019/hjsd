import { expect, test } from "@playwright/test";
import { installUiMock } from "../support/ui-mock";

test("微博铺货 PC 可直达，H5 有电脑端提示和返回入口", { tag: ["@mock-ui", "@v-workbench-weibo"] }, async ({ page, context }, info) => {
  await installUiMock({ context }, info);
  await page.route("**/api/workbench/weibo/state", route => route.fulfill({ json: { products: [], records: [], tasks: [] } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/workbench/weibo");
  await expect(page.getByRole("tab", { name: "商品采集" })).toBeVisible();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/workbench/weibo");
    await expect(page.getByRole("heading", { name: "微博铺货" })).toBeVisible();
    await expect(page.getByText("请在电脑端打开微博铺货")).toBeVisible();
    await page.getByRole("button", { name: "返回工作台" }).click();
    await expect(page).toHaveURL(/#\/workbench$/);
  }
});
