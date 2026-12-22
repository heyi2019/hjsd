import { captureUiResponses } from "../support/ui-mock";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { createModalOrders } from "../business/modal-orders";
import { openBusinessAction, type Action } from "../business/modal-navigation";
import { defaultWorkspace } from "../support/default-workspace";
import { workflow } from "../support/modal-workflows";
import { checkModalSelects, checkSelectPosition } from "../support/h5-modal-select";

test.beforeEach(captureUiResponses);

test.use({ viewport: { width: 390, height: 730 }, isMobile: true, hasTouch: true });

test("H5 回收提号代挂建单逐项选择并检查区服、包赔联动", { tag: "@h5-select" }, async ({ page, request }, info) => {
  test.setTimeout(150000);
  const { tag, call, go, btn, dialog } = workflow(page, request, info);
  await call("/game-types", { name: tag, channel_regions: [{ label: "测试区" }] });
  await call("/customers", { display_name: tag });
  await call("/counterparties", { type: "PEER", display_name: tag, source: "E2E" });
  for (const [name, count] of [["自营·回收", 11], ["提号", 11], ["代挂", 7]] as const) {
    await test.step(name, async () => {
      await go("");
      await btn(name);
      await checkModalSelects(dialog, count, { 游戏类型: tag, 中介类型: "包赔" });
    });
  }
});

async function business(page: Page, request: APIRequestContext, actions: [Action, number][]) {
  test.setTimeout(180000);
  const orders = await createModalOrders(request);
  for (const [action, count] of actions) {
    await test.step(action, async () => {
      await page.goto("about:blank");
      const dialog = await openBusinessAction(page, true, orders, action);
      await checkModalSelects(dialog, count, { 中介类型: "包赔" });
    });
  }
}

test("H5 库存和订单操作弹窗逐项选择", { tag: "@h5-select" }, async ({ page, request }) => {
  await business(page, request, [
    ["寄售（上架）", 2], ["下架", 2], ["描述", 1], ["作图", 1], ["售出", 7],
    ["返点", 2], ["资金收支", 2], ["取消入库", 1], ["分润配置", 3], ["取消售出", 1], ["取消分期", 1],
  ]);
});

test("H5 分期各操作弹窗逐项选择", { tag: "@h5-select" }, async ({ page, request }) => {
  await business(page, request, [
    ["登记收款", 3], ["提前结清", 2], ["减免", 1], ["展期", 1], ["登记回收", 1],
    ["换绑交付", 1], ["终止分期并退款", 2], ["登记违约", 1],
  ]);
});

test("H5 资金登记、划转、押金、对账和工资弹窗逐项选择", { tag: "@h5-select" }, async ({ page, request }, info) => {
  test.setTimeout(120000);
  const { tag, call, go, btn, dialog, tab } = workflow(page, request, info);
  const { stock } = await createModalOrders(request);
  await call("/counterparties", { type: "PEER", display_name: tag, source: "E2E" });
  for (const [panel, name, count] of [
    ["总览", /^划\s*转$/, 3], ["工作室运营", "记一笔", 3], ["押金", "新增占用", 6],
    ["对账", "新增对账", 2], ["工资发放", "新增工资项目", 1],
  ] as const) {
    await test.step(panel, async () => {
      await go("funds");
      await tab(panel);
      await btn(name);
      await checkModalSelects(dialog, count, { 来源订单编号: stock.number });
    });
  }
});

test("H5 客户、合作方和需求新建弹窗逐项选择", { tag: "@h5-select" }, async ({ page, request }, info) => {
  test.setTimeout(90000);
  const { tag, call, go, btn, dialog, tab } = workflow(page, request, info);
  await call("/customers", { display_name: tag });
  for (const [panel, count] of [["客户", 7], ["合作方", 2], ["客户需求池", 3]] as const) {
    await test.step(panel, async () => {
      await go("customers");
      if (panel !== "客户") await tab(panel);
      await btn("新建");
      await checkModalSelects(dialog, count);
    });
  }
});

test("H5 用户编辑弹窗与新增角色逐项选择", { tag: "@h5-select" }, async ({ page, request }, info) => {
  const { settings, btn, dialog } = workflow(page, request, info);
  await defaultWorkspace(request);
  await settings("人员与团队", "用户管理");
  await btn("编辑");
  await checkModalSelects(dialog, 4);
  await settings("角色与权限");
  await btn("新增");
  await checkModalSelects(page.getByRole("region", { name: "新增角色" }), 1);
});

test("H5 寄售、返点和资金明细行内编辑及分期售出下拉", { tag: "@h5-select" }, async ({ page, request }, info) => {
  test.setTimeout(90000);
  const orders = await createModalOrders(request);
  const { call, btn } = workflow(page, request, info);
  const pools = await call("/pools");
  await call(`/orders/${orders.stock.id}/cashflows`, {
    pool_id: pools[0].id, occurred_on: "2026-11-01", direction: "OUT", category: "OTHER",
    amount: "25.00", note: "手续费", operator_user_ids: [1],
  });
  for (const action of ["寄售（上架）", "返点", "资金收支", "售出"] as const) {
    await test.step(action, async () => {
      await page.goto("about:blank");
      const dialog = await openBusinessAction(page, true, orders, action);
      if (action === "售出") {
        await dialog.getByText("分期付款", { exact: true }).tap();
        await checkModalSelects(dialog.locator(".inventory-sale-installment-fields--grid"), 1);
      } else {
        await btn("编辑", dialog);
        await checkModalSelects(dialog.getByRole("table").last(), action === "寄售（上架）" ? 2 : 1, "inspect");
      }
    });
  }
});

test("H5 合约详情、工资项目编辑与奖金扣款下拉", { tag: "@h5-select" }, async ({ page, request }, info) => {
  const { settled } = await createModalOrders(request);
  const { tag, call, tab, go, btn, dialog } = workflow(page, request, info);
  await go("business/collections");
  await btn(settled.contract);
  await checkModalSelects(dialog, 2, "inspect");
  await call("/payroll/projects", { name: tag, kind: "BONUS" });
  await go("funds");
  await tab("工资发放");
  await btn("编辑", page.locator(".payroll-project").filter({ hasText: tag }));
  await expect(dialog.getByRole("combobox", { name: /类型/ })).toBeDisabled();
  await go("funds");
  await tab("工资发放");
  await btn(/登记奖金\/扣款|登记历史工资/);
  await checkModalSelects(dialog, 2);
});

test("H5 游戏资料库皮肤新增和编辑的所属英雄下拉", { tag: "@h5-select" }, async ({ page, request }, info) => {
  const { tag, call, go, btn, dialog } = workflow(page, request, info);
  const game = (await call("/game-types"))[0];
  const path = `/game-types/${game.id}/catalog`;
  const hero = await call(path, { kind: "hero", name: tag, aliases: [], revision: 0, hero_id: null });
  await call(path, { kind: "skin", name: tag + "皮肤", aliases: [], revision: 0, hero_id: hero.id });
  for (const edit of [false, true]) {
    await go("settings/config-center/master/game-types");
    await btn(game.name + "资料库");
    await dialog.getByRole("tab", { name: /^皮肤/ }).tap();
    if (edit) await btn("编辑", dialog.getByRole("row").filter({ hasText: tag + "皮肤" }));
    else await btn("新增皮肤", dialog);
    await checkModalSelects(dialog.locator(".game-catalog__editor"), 1, { 所属英雄: tag });
  }
});

test("H5 台账和设置导出模板抽屉选择已保存模板", { tag: "@h5-select" }, async ({ page, request }, info) => {
  const { tag, go, btn, link, dialog } = workflow(page, request, info);
  await go("settings/config-center");
  await link("工作台与偏好");
  await link("导出模板");
  await btn("管理导出模板");
  await dialog.getByLabel("导出模板名称").fill(tag);
  await btn("保存模板", dialog);
  await btn("恢复标准模板", dialog);
  await checkModalSelects(dialog, 1);
  await expect(dialog.getByLabel("导出模板名称")).toHaveValue(tag);
  await go("business/ledger");
  await btn("筛选");
  await btn("导出");
  await page.getByRole("menuitem", { name: /自定义导出模板/ }).tap();
  await checkModalSelects(dialog, 1);
  await expect(dialog.getByLabel("导出模板名称")).toHaveValue(tag);
});

test("H5 提号横屏长菜单不遮挡字段且末项可点选", { tag: "@h5-select" }, async ({ page, request }, info) => {
  const { go, btn, dialog } = workflow(page, request, info);
  await go("");
  await btn("提号");
  for (const [width, height] of [[844, 390], [568, 320]]) {
    await page.setViewportSize({ width, height });
    for (const name of ["提号操作人", "交易平台"]) {
      await test.step(`${width}×${height} ${name}`, async () => {
        const field = dialog.getByRole("combobox", { name: new RegExp(name) });
        const control = dialog.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: new RegExp(name) }) });
        await control.evaluate(node => node.scrollIntoView({ block: "center" }));
        await control.locator(".ant-select-selector").tap({ position: { x: 6, y: 14 } });
        const popup = await checkSelectPosition(field);
        const list = popup.locator(".rc-virtual-list-holder");
        await expect.poll(() => list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
        const option = popup.locator(".ant-select-item-option:not(.ant-select-item-option-disabled, .ant-select-item-option-selected)").last();
        const label = await option.innerText();
        await option.tap();
        await expect(control).toContainText(label.trim());
        if (await field.getAttribute("aria-expanded") === "true") await field.press("Escape");
        await expect(popup).toHaveCount(0);
      });
    }
  }
});
