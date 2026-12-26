import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { workflow } from "../support/modal-workflows";

async function invalidColumnMark(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, btn, click } = workflow(page, request, info);
  await settings("配置中心", "列表字段");
  await btn("列表偏好");
  const chooseSecond = async (name: string) => {
    const control = page.locator(".list-view-editor .ant-select").filter({ has: page.getByRole("combobox", { name }) });
    await click(control.locator(".ant-select-selector"));
    const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
    await click(options.nth(1));
    await expect(options).toHaveCount(0);
  };
  await chooseSecond("颜色标记");
  const trigger = page.getByLabel("标记触发值", { exact: true });
  await expect(trigger).toBeVisible();
  await chooseSecond("配置列");
  await expect(trigger).toBeHidden();
  await btn("保存列表偏好");
  const warning = page.locator(".list-view-editor .ant-alert");
  await expect(warning).toContainText("标记条件");
  await expect(trigger).toBeVisible();
  await trigger.fill("修正");
  await expect(warning).toHaveCount(0);
  await btn(/取\s*消/, page.locator(".list-view-editor"));
}

async function listPreferences(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, btn, mobile, click } = workflow(page, request, info);
  const open = async () => {
    await settings("配置中心", "列表字段");
    await btn("列表偏好");
  };
  await open();
  const width = page.getByLabel("列宽（像素）", { exact: true });
  const value = mobile ? "179" : "183";
  await width.fill(value);
  await width.blur();
  const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/view"));
  await btn("保存列表偏好");
  expect((await saved).ok()).toBeTruthy();
  await open();
  await expect(width).toHaveValue(value);
  await page.route("**/api/list-columns/*/view", route => route.fulfill({
    status: 409, json: { message: "列表配置版本已变化" },
  }), { times: 1 });
  await btn("保存列表偏好");
  await expect(page.locator(".list-view-editor .ant-alert")).toBeVisible();
  await btn(/取\s*消/, page.locator(".list-view-editor"));
  await expect(page.locator(".list-columns-panel .ant-alert")).toHaveCount(0);
  await page.route("**/api/list-columns/custom-fields", route => route.fulfill({
    json: ["HS", "TH"].map(scope => ({
      scope, scope_label: scope === "HS" ? "回收" : "提号", field_key: "vip", field_type: "TEXT",
      label: "会员等级", options: [],
    })),
  }), { times: 1 });
  await btn("新增列");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("新增自定义列")).toBeVisible();
  await click(dialog.locator(".list-columns__add-fields .ant-select-selector"));
  await click(page.locator(".list-column-field-pop").getByText("会员等级（提号）", { exact: true }));
  await expect(dialog.getByLabel("自定义列列名")).toHaveAttribute("placeholder", "会员等级");
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 列表偏好跨列校验回到未填写触发值的列", ({ page, request }, info) => invalidColumnMark(page, request, info));
  test("PC 列表偏好保存回显，取消编辑清除错误并打开新增列", ({ page, request }, info) => listPreferences(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 列表偏好跨列校验回到未填写触发值的列", ({ page, request }, info) => invalidColumnMark(page, request, info));
  test("H5 列表偏好保存回显，取消编辑清除错误并打开新增列", ({ page, request }, info) => listPreferences(page, request, info));
});
