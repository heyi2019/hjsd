import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { workflow } from "../support/modal-workflows";

async function verifySettings(page: Page, request: APIRequestContext, info: TestInfo) {
  const { btn, call, click, mobile, settings, tab, tag } = workflow(page, request, info);
  const game = "资料" + tag;
  const hero = "英雄" + tag;
  await call("/game-types", { name: game, channel_regions: [{ label: "测试区" }] });
  const openCatalog = async () => {
    await settings("游戏知识库");
    await btn(game + "资料库");
  };
  await openCatalog();
  if (mobile) await btn("新增英雄");
  await page.getByLabel("标准名称", { exact: true }).fill(hero);
  const saved = page.waitForResponse(r => r.request().method() === "POST" && /\/game-types\/\d+\/catalog$/.test(r.url()));
  await btn("新增英雄");
  expect((await saved).ok()).toBeTruthy();
  await openCatalog();
  await expect(page.getByText(hero, { exact: true })).toBeVisible();

  await settings("AI 配置");
  await btn("新增模型");
  await click(page.getByText("使用本地电脑执行", { exact: true }));
  await expect(page.getByPlaceholder("电脑名称")).toBeVisible();
  await btn("刷新设备");
  await click(page.locator(".ai-model-form").getByRole("button", { name: /取\s*消/ }));
  await btn("核对中断的模型调用");
  await expect(page.locator(".ai-model-pending")).toContainText(/暂无待核对记录|任务 #/);
  await tab("AI 用量");
  await btn("查看最近 50 次调用");
  await expect(page.locator(".ai-model-usage__summary")).toContainText("次费用未知");
}

test.describe("桌面设置", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 保存并重读游戏资料，查看执行设备、待核对调用和模型用量", ({ page, request }, info) => verifySettings(page, request, info));
});

test.describe("手机设置", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 保存并重读游戏资料，查看执行设备、待核对调用和模型用量", ({ page, request }, info) => verifySettings(page, request, info));
});
