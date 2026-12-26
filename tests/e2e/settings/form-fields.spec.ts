import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { workflow } from "../support/modal-workflows";

async function formConditions(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click } = workflow(page, request, info);
  await page.route("**/api/order-form-fields/section-labels?*", route =>
    route.fulfill({ json: { EXTRA: "资料补录" } }));
  await page.route("**/api/order-form-fields?*", async route => {
    const response = await route.fetch();
    const [base] = await response.json();
    await route.fulfill({ response, json: [
      { ...base, field_key: "source", label: "来源类型", field_type: "SELECT",
        options: [{ value: "old", label: "历史来源", disabled: true }] },
      { ...base, id: -2, section: undefined, field_key: "memo", label: "补充说明", required: false,
        required_when: { field: "source", op: "eq", values: ["old"], join: "any",
          second: { field: "source", op: "eq", values: ["gone"] } } },
    ] });
  });
  await settings("配置中心");
  if (mobile) {
    await link("字段配置");
    await link("表单字段");
    await click(page.getByRole("row", { name: /编辑补充说明/ }).getByRole("button", { name: "更多字段" }));
  } else await btn("表单字段");
  const memo = page.getByRole("row", { name: /编辑补充说明/ });
  await expect(memo.getByText("资料补录", { exact: true })).toBeVisible();
  await expect(page.getByLabel("条件_memo")).toBeVisible();
  await expect(page.getByLabel("条件_memo")).toHaveText("条件必填：来源类型 等于 历史来源 或 来源类型 等于 gone");
}

async function layoutOrder(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click, call, tag } = workflow(page, request, info);
  const device = mobile ? "h5" : "pc";
  const other = mobile ? "pc" : "h5";
  const url = "/order-form-fields/device-layouts?order_type_code=HS";
  const before = await call(url);
  const add = (index: number) => call("/order-form-fields", {
    order_type_code: "HS", field_key: "layout_" + tag.slice(-5) + "_" + index,
    field_type: "TEXT", label: tag + index, section: "EXTRA", sort_order: (mobile ? 900 : 800) + index,
  });
  const first = await add(1);
  const second = await add(2);
  const openLayout = async () => {
    await settings("配置中心");
    if (mobile) {
      await link("字段配置");
      await link("表单字段");
    } else await btn("表单字段");
    await click(page.getByText(device.toUpperCase() + " 布局", { exact: true }));
  };
  await openLayout();
  const rows = page.locator(".device-layout-editor__row span").filter({ hasText: tag });
  await expect(rows).toHaveText([first.label, second.label]);
  await btn("上移" + second.label);
  await expect(rows).toHaveText([second.label, first.label]);
  await btn("保存" + device.toUpperCase() + "布局");
  await expect(page.getByText(device.toUpperCase() + " 布局已保存")).toBeVisible();
  const saved = await call(url);
  expect(saved[device].sections.EXTRA.field_order.filter((id: number) => [first.id, second.id].includes(id)))
    .toEqual([second.id, first.id]);
  expect(saved[other]).toEqual(before[other]);
  await openLayout();
  await expect(rows).toHaveText([second.label, first.label]);
}

async function copySource(page: Page, request: APIRequestContext, info: TestInfo) {
  const { settings, mobile, link, btn, click, call, tag } = workflow(page, request, info);
  const add = (suffix: string) => call("/order-form-fields", {
    order_type_code: "HS", field_key: "copy_" + tag.slice(-5) + "_" + suffix,
    field_type: "TEXT", label: tag + suffix, section: "EXTRA",
  });
  const source = await add("source");
  const target = await add("target");
  await settings("配置中心");
  if (mobile) {
    await link("字段配置");
    await link("表单字段");
  } else await btn("表单字段");
  await btn("编辑" + target.label);
  const selector = page.locator(".ant-select").filter({ has: page.locator('input[id$="copy_from"]') });
  await click(selector.locator(".ant-select-selector"));
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
  await expect(options.filter({ hasText: source.label })).toBeVisible();
  await expect(options.filter({ hasText: target.label })).toHaveCount(0);
  await click(options.filter({ hasText: source.label }));
  await expect(selector).toContainText(source.label);
  await btn("保存字段");
  await expect.poll(async () => {
    const fields = await call("/order-form-fields?order_type_code=HS");
    return fields.find((field: { id: number }) => field.id === target.id)?.input_rules?.copy_from;
  }).toBe(source.field_key);
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 自动带入来源排除自身并保存文本字段键", ({ page, request }, info) => copySource(page, request, info));
  test("PC 表单布局调序保存刷新并保留另一端配置", ({ page, request }, info) => layoutOrder(page, request, info));
  test("PC 表单条件回显停用名称和已删除编码", ({ page, request }, info) => formConditions(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 自动带入来源排除自身并保存文本字段键", ({ page, request }, info) => copySource(page, request, info));
  test("H5 表单布局调序保存刷新并保留另一端配置", ({ page, request }, info) => layoutOrder(page, request, info));
  test("H5 表单条件回显停用名称和已删除编码", ({ page, request }, info) => formConditions(page, request, info));
});
