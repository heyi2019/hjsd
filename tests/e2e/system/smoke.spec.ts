import { inspectAccessibility, inspectContrast, inspectFocus } from "../../../frontend/scripts/ui/ux-accessibility.mjs";
import { inspectBoundaries } from "../../../frontend/scripts/ui/ux-boundaries.mjs";
import { installUiMock } from "../support/ui-mock";
import { expect, test } from "@playwright/test";
import { NAV_LABELS, navItem } from "../support/api-stub";

test.beforeEach(installUiMock);

/**
 * 导航冒烟：验证 AppShell 在 DEV 态零登录即可挂载，主导航完整且工作台可达。
 */
test("AppShell 渲染且 6 个导航入口齐全", { tag: ["@core", "@mock-ui"] }, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "主导航" });
  await navigation.waitFor({ state: "visible", timeout: 15000 });
  await Promise.all(NAV_LABELS.map(label => expect(navItem(page, label)).toBeVisible()));

  const workbench = navItem(page, "工作台");
  await workbench.click();
  await Promise.all([
    expect(workbench).toHaveAttribute("aria-current", "page"),
    expect(page.locator("main, .app-main, [class*='content']").first()).toBeVisible(),
  ]);
  expect(errors).toEqual([]);
});

test("双端共享布局按可见元素边界验收，允许局部横滚和隐藏内容", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.goto("/");
  for (const width of [1440, 641, 640, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".workbench-page:visible")).toHaveClass(width <= 640 ? /h5-workbench/ : /ui-stack/);
    await expect.poll(async () => (await page.evaluate(inspectBoundaries)).checked).toBeGreaterThan(1);
    await expect.poll(async () => (await page.evaluate(inspectBoundaries)).violations).toEqual([]);
  }
  await page.setContent(`<style>
    .ui-stack {display:flex; flex-direction:column; gap:8px; width:160px; height:300px}
    .ui-stack > div {height:32px}
  </style><div class="ui-stack">
    <div style="overflow-x:auto"><div style="width:900px">宽表格</div></div>
    <div hidden style="width:2000px"></div><div>普通内容</div><div style="margin-block-start:auto">贴底内容</div>
  </div>`);
  expect((await page.evaluate(inspectBoundaries)).violations).toEqual([]);
  await page.setContent(`<style>
    body { margin:0 }
    button { display:block; height:40px }
    footer { position:fixed; inset:auto 0 0; height:60px }
  </style><div style="height:calc(100vh - 40px)"></div>
  <button>可滚动露出</button><div style="height:130px"></div><footer></footer>`);
  const reachable = await page.evaluate(inspectBoundaries);
  expect(reachable.violations).toEqual([]);
  expect(reachable.counts.revealed).toBe(1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.locator("button + div").evaluate(el => el.remove());
  expect((await page.evaluate(inspectBoundaries)).violations).toContainEqual(expect.objectContaining({ rule: "action-covered" }));
});

test("页面未出现滚动条时仍识别局部裁切、间距叠加、重叠、弹窗越界及操作遮挡", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.setContent(`<style>
    .ui-stack {display:flex; flex-direction:column; gap:8px; width:160px; overflow:hidden}
    .ui-stack > div {height:32px}
    .ant-modal {position:fixed; left:-15px; top:250px; width:250px; height:100px}
  </style><div class="ui-stack">
    <div style="width:220px"></div><div style="margin-top:12px"></div><div style="margin-top:-19px"></div>
  </div><div class="ant-modal" role="dialog"><button style="margin-left:30px">确认</button>
    <div style="position:absolute;inset:0"></div>
  </div>`);
  const result = await page.evaluate(inspectBoundaries);
  const ids = result.violations.map((item: { rule: string }) => item.rule);
  expect(ids).not.toContain("viewport-overflow");
  expect(ids).toEqual(expect.arrayContaining(["container-overflow", "stack-spacing", "stack-overlap", "overlay-bounds", "action-covered"]));
});

test("PC 与 H5 主导航各默认页面不越界，操作中心点可命中", { tag: ["@mock-ui"] }, async ({ page }) => {
  test.slow(); // 五档宽度依次切换 27 个入口，保留每次渲染的独立等待上限。
  for (const width of [1440, 641, 640, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const links = page.locator(".nav-item[data-nav-key]:visible");
    await expect(links).toHaveCount(width <= 640 ? 5 : 6);
    const keys = await links.evaluateAll(items => items.map(item => item.getAttribute("data-nav-key")));
    const totals = { fonts: 0, heights: 0, gaps: 0 };
    for (const key of keys) {
      const link = page.locator(`.nav-item[data-nav-key="${key}"]`);
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".page-content .ui-stack:visible").first()).toBeVisible();
      await expect(page.locator(".page-loading:visible")).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await expect.poll(async () => {
        const result = await page.evaluate(inspectBoundaries);
        if (!result.counts.containers) return ["未测到共享容器"];
        if (!result.violations.length) {
          totals.fonts += result.counts.fonts;
          totals.heights += result.counts.heights;
          totals.gaps += result.counts.gaps;
        }
        return result.violations;
      }, { message: width + "px / " + key, timeout: 3000 }).toEqual([]);
    }
    for (const [kind, count] of Object.entries(totals)) expect(count, width + "px / " + kind).toBeGreaterThan(0);
  }
});

test("共享控件实际字号、高度和布局间距偏离规范时报告，隐藏控件不误报", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.setContent(`<style>
    .ui-stack {display:flex;flex-direction:column;gap:18px}
    .ui-filter-bar {display:flex;gap:15px}
    .ui-export-button {height:30px;font-size:12px}
  </style><main class="ui-stack"><div class="ui-filter-bar"><button class="ui-export-button">导出</button>
    <button class="ui-export-button" hidden>不可见</button></div><div>列表</div></main>`);
  const result = await page.evaluate(inspectBoundaries);
  const rules = result.violations.map((item: {rule: string}) => item.rule);
  expect(rules).toEqual(expect.arrayContaining(["render-font", "render-height", "render-gap"]));
  expect(rules.filter((id: string) => id === "render-font")).toHaveLength(1);
  // 手机横屏时宽度超过 640px，AppShell 仍然启用 H5 布局。
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setContent('<html data-h5-period="day"><body><div class="ant-card-head-title" style="font-size:16px">标题</div></body></html>');
  expect((await page.evaluate(inspectBoundaries)).violations).toContainEqual(
    expect.objectContaining({ rule: "render-font", actual: 16, expected: 15 }),
  );
});

test("对比度、触控和焦点按可见结果检查，不按组件类名跳过", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.setContent(`<style>
    button { width:16px; height:16px; padding:0; border:0 }
    .spaced { margin-inline:32px }
    .proxy:focus-within { outline: 2px solid blue }
    input { opacity:0; outline:none }
  </style>
  <span class="ant-tag" style="color:#eee">浅色状态</span>
  <div><button class="ant-pagination">前</button><button>后</button><button class="spaced">远</button></div>
  <div hidden><button>隐藏</button></div>
  <div class="proxy"><input class="ant-select-selection-search-input" aria-label="筛选"></div>
  <input id="lost" aria-label="无反馈">`);
  const contrast = await page.evaluate(inspectContrast);
  expect(contrast.fails).toEqual(expect.arrayContaining([expect.objectContaining({ text: "浅色状态" })]));
  const targets = await page.evaluate(inspectAccessibility);
  expect(targets.tinyTargets.map((t: { text: string }) => t.text)).toEqual(["前", "后"]);
  expect(targets.spacedTargets).toHaveLength(1);
  await page.locator(".proxy input").focus();
  expect(await page.evaluate(inspectFocus)).toMatchObject({ visible: true, focusRing: true });
  await page.locator("#lost").focus();
  expect(await page.evaluate(inspectFocus)).toMatchObject({ visible: false, focusRing: false });
});
