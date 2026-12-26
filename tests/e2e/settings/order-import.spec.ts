import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { importWorkbook } from "../support/import-workbook";
import { workflow } from "../support/modal-workflows";

async function imported(page: Page, request: APIRequestContext, info: TestInfo) {
  const { tag, settings, call, btn, dialog, send } = workflow(page, request, info);
  const number = (await call("/sequences")).find((r: { prefix: string }) => r.prefix === "DG").next_number;
  const user = await call("/auth/me");
  await settings("订单导入");
  await page.getByRole("radio", { name: "带详情导入" }).check();
  await page.getByRole("checkbox", { name: "订单详情" }).click();
  const buffer = importWorkbook({
    主订单信息: [["业务类型", "入库操作人", "入库时间", "回收价", "提号价"], ["代挂", user.username, "2026-10-17", "", ""]],
    详情信息: [[], [], ["主表行号", "订单备注"], [2, "原备注"]],
  });
  await page.getByLabel("选择订单文件").setInputFiles({
    name: tag + ".xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer,
  });
  await btn("预检文件");
  if (page.viewportSize()!.width <= 640) {
    await btn("编辑");
    await checkModalSelects(dialog, 2, "inspect");
    await btn(/^取\s*消$/, dialog);
    await expect(dialog).toBeHidden();
  }
  await btn("编辑详情");
  await checkModalSelects(dialog, 1, "inspect");
  await dialog.getByLabel("订单备注").fill(tag + "重检备注");
  await send("修改导入行", "保存并重新预检", "/order-imports/preview");
  await expect(dialog).toBeHidden();
  const done = page.waitForResponse(r => r.url().endsWith("/order-imports/execute"));
  await btn("确认导入");
  const response = await done;
  expect(response.ok(), await response.text()).toBeTruthy();
  const list = await call("/orders?keyword=" + number);
  const order = list.items.find((r: { order_no: string }) => r.order_no === number);
  expect(await call("/orders/" + order.id)).toMatchObject({ note: tag + "重检备注", owner_id: user.id });
  const history = (await call("/order-imports/history")).find((r: { file_name: string }) => r.file_name === tag + ".xlsx");
  expect(history.created).toBe(1);
  await call("/order-imports/history/" + history.id + "/revert", {});
  expect((await call("/orders?keyword=" + number)).items).toHaveLength(0);
}

test.describe("PC", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 修改导入行并重新预检后入库和撤回", { tag: "@core" }, ({ page, request }, info) => imported(page, request, info));
});

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 修改导入行并重新预检后入库和撤回", ({ page, request }, info) => imported(page, request, info));
});
