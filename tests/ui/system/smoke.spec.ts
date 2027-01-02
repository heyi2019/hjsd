import { auditDialogCycle, auditSections, waitForPanels } from "../../e2e/support/ui-matrix";
import { captureFocusStyles, measureAccessibility, inspectContrast, inspectFocus } from "../../../frontend/scripts/ui/ux-accessibility.mjs";
import { measureContrast } from "../../../frontend/scripts/ui/ux-contrast-pixels.mjs";
import { stateTargets, summarizeViews, ruleCoverage, accessibilityFailures, navigationTargets, summarizeCoverage } from "../../../frontend/scripts/ui/ux-coverage.mjs";
import { writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { uiResponse } from "../../e2e/support/ui-data";
import { standard, auditStates, auditViewports } from "../../../frontend/scripts/ui/standards.mjs";
import { expandedFilters, inspectBoundaries, measureBoundaries, waitForStableLayout } from "../../../frontend/scripts/ui/ux-boundaries.mjs";
import { verifyFocus, verifyNavigation, verifyRecovery } from "../../e2e/support/ui-runtime";
import { installUiMock } from "../../e2e/support/ui-mock";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { navItem } from "../../e2e/support/api-stub";

test.beforeEach(installUiMock);

async function compareVisual(target: Locator, name: string) {
  if (process.platform === "darwin" || process.env.ERP_UI_VISUAL === "1") {
    await expect(target).toHaveScreenshot(name + ".png", {
      animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.002,
    });
  }
}

test("PC 和 H5 工作室运营图标齐全且与文字分开，工资操作保留图标和横排文字", { tag: "@mock-ui" }, async ({ page }) => {
  await page.route("**/api/cashflows/studio-summary**", route => route.fulfill({ json: {
    items: [], count: 24690, count_in: 12345, count_out: 12345,
    income: "123456789.99", expense: "400000000.01", net: "-276543210.02",
  } }));
  for (const width of [1440, 1280, 846, 641, 390, 320]) {
    const mobile = width <= 640;
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/funds?tab=studio-operations");
    const totals = page.locator(mobile ? ".h5-studio-totals:visible" : ".finance-totals:visible");
    await expect(totals).toContainText("123,456,789.99");
    await expect(totals).toContainText("276,543,210.02");
    if (!mobile) await expect(totals.locator(".ui-stat__hint")).toHaveText(["12345 笔", "12345 笔"]);
    const wrapped = await totals.locator(".ui-stat__label,.ui-stat__value,.ui-stat__hint,.h5-studio-net > span")
      .evaluateAll(labels => labels.flatMap(label => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const line = parseFloat(getComputedStyle(label).lineHeight);
        return range.getBoundingClientRect().height > line * 1.5 ? [label.textContent] : [];
      }));
    expect(wrapped, width + "px 统计卡文字换行").toEqual([]);
    const metrics = mobile ? ["studioIn", "studioOut", "net"] : ["studioIn", "studioOut", "net", "studioCount"];
    await expect(totals.locator("svg.finance-metric-art")).toHaveCount(metrics.length);
    for (const metric of metrics) {
      const art = totals.locator(`svg[data-metric="${metric}"]`);
      await expect(art).toBeVisible();
      const geometry = await art.evaluate(svg => {
        const box = svg.getBoundingClientRect();
        const card = svg.closest(".ui-stat,.h5-studio-net")!;
        const bounds = card.getBoundingClientRect();
        const overlaps = [...card.querySelectorAll(".ui-stat__label,.ui-stat__value,.ui-stat__hint,.h5-studio-net > span")].some(label => {
          const range = document.createRange();
          range.selectNodeContents(label);
          const text = range.getBoundingClientRect();
          return text.right > box.left && text.left < box.right && text.top < box.bottom && text.bottom > box.top;
        });
        return { size: Math.min(box.width, box.height), overlaps,
          inside: box.left >= bounds.left - 1 && box.right <= bounds.right + 1
            && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1 };
      });
      expect(geometry.size, width + "px " + metric).toBeGreaterThanOrEqual(mobile ? 23 : 41);
      expect(geometry).toMatchObject({ inside: true, overlaps: false });
    }
    await page.goto("/#/funds?tab=payroll");
    const toolbar = page.locator(".payroll-toolbar:visible");
    const create = toolbar.locator(".ui-list-action,.h5-toolbar-action");
    await expect(create).toBeVisible();
    await expectSingleIcon(create.locator("svg"), mobile ? 12 : 13);
    await expect(create.locator('svg[data-icon="plus"]')).toBeVisible();
    if (mobile) {
      const actions = ["核算工资", "登记奖金/扣款", "新增工资项目", "发薪日设置"];
      await expect(toolbar.getByRole("button")).toHaveCount(actions.length);
      for (const name of actions) {
        await expect(toolbar.getByRole("button", { name, exact: true })).toBeVisible();
      }
      expect(await create.evaluate(el => Math.round(parseFloat(getComputedStyle(el).fontSize)))).toBe(14);
      // 四个入口可整项换行，保持单个按钮高度和完整文案。
      const layout = await toolbar.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const buttons = Array.from(el.querySelectorAll("button"));
        const rects = buttons.map(button => button.getBoundingClientRect());
        return {
          rows: new Set(rects.map(rect => Math.round(rect.top))).size,
          height: el.clientHeight,
          fits: rects.every((rect, i) => Math.round(rect.height) === 36
            && rect.left >= bounds.left && rect.right <= bounds.right
            && buttons[i].scrollWidth <= buttons[i].clientWidth && buttons[i].scrollHeight <= buttons[i].clientHeight),
        };
      });
      expect(layout.rows).toBeLessThanOrEqual(2);
      expect(layout.height).toBe(36 * layout.rows);
      expect(layout.fits).toBe(true);
    }
  }
});

async function expectSingleIcon(icon: import("@playwright/test").Locator, size: number) {
  // rem 换算可能产生不足一个 CSS 像素的尾差，比较实际占位并同时校验数量。
  await expect.poll(() => icon.evaluateAll(nodes => nodes.map(node => {
    const { width, height } = node.getBoundingClientRect();
    return [Math.round(width), Math.round(height)];
  }))).toEqual([[size, size]]);
  await expect(icon).toBeVisible();
}

test("PC 和 H5 导航、订单菜单及弹窗图标不缺失不重复，尺寸正确且按钮有名称", { tag: "@mock-ui" }, async ({ page }) => {
  for (const width of [1440, 641, 390, 320]) {
    const mobile = width <= 640;
    await page.setViewportSize({ width, height: 844 });
    // 从独立页面打开台账，避免上一种宽度下的弹窗遮住当前操作。
    await page.goto(`/?viewport=${width}#/business/ledger`);
    const nav = page.locator(".nav-item[data-nav-key]:visible");
    await expect(nav).toHaveCount(mobile ? 5 : 6);
    for (const link of await nav.all()) {
      const size = mobile ? (await link.getAttribute("data-nav-key") === "workbench" ? 28 : 24) : (width > 960 ? 18 : 14);
      await expectSingleIcon(link.locator("svg"), size);
    }
    await expect(page.getByRole("button", { name: "", exact: true })).toHaveCount(0);
    if (mobile) {
      await page.getByRole("button", { name: /HS0010/ }).first().click();
      await page.getByRole("button", { name: "操作", exact: true }).click();
    } else {
      await page.getByRole("row").filter({ hasText: "HS0010" }).getByRole("button", { name: "更多" }).click();
    }
    const menu = page.getByRole("menu");
    const cancel = menu.getByRole("menuitem", { name: "取消售出" });
    await expect(cancel).toBeVisible();
    const items = menu.locator(".ant-dropdown-menu-item:visible");
    await expect(items.first()).toBeVisible();
    for (const item of await items.all()) {
      const icon = item.locator("svg");
      await expectSingleIcon(icon, 16);
      await expect(icon).not.toHaveAttribute("data-icon", "ellipsis");
    }
    await cancel.click();
    const dialog = page.getByRole("dialog");
    const titleIcon = dialog.locator(".ant-modal-title svg");
    await expectSingleIcon(titleIcon, 20);
    await expect(titleIcon).toHaveAttribute("data-icon", "rollback");
    await expect(dialog.getByRole("button", { name: "", exact: true })).toHaveCount(0);
  }
});

test("双端共享布局按可见元素边界验收，允许局部横滚和隐藏内容", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.goto("/");
  for (const {w:width,h:height} of auditViewports) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".workbench-page:visible")).toHaveClass(width <= standard.viewport.narrow ? /h5-workbench/ : /ui-stack/);
    await expect.poll(async () => (await page.evaluate(inspectBoundaries, standard)).checked).toBeGreaterThan(1);
    await expect.poll(async () => (await measureBoundaries(page)).violations).toEqual([]);
  }
  await page.setContent(`<style>
    .ui-stack {display:flex; flex-direction:column; gap:8px; width:160px; height:300px}
    .ui-stack > div {height:32px}
  </style><div class="ui-stack">
    <div style="overflow-x:auto"><div style="width:900px">宽表格</div></div>
    <div hidden style="width:2000px"></div><div>普通内容</div><div style="margin-block-start:auto">贴底内容</div>
  </div>`);
  expect((await page.evaluate(inspectBoundaries, standard)).violations).toEqual([]);
  await page.setContent(`<style>
    body { margin:0 }
    button { display:block; height:40px }
    footer { position:fixed; inset:auto 0 0; height:60px }
  </style><div style="height:calc(100vh - 40px)"></div>
  <button>可滚动露出</button><div style="height:130px"></div><footer></footer>`);
  const reachable = await page.evaluate(inspectBoundaries, standard);
  expect(reachable.violations).toEqual([]);
  expect(reachable.counts.revealed).toBe(1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.locator("button + div").evaluate(el => el.remove());
  expect((await page.evaluate(inspectBoundaries, standard)).violations).toContainEqual(expect.objectContaining({ rule: "action-covered" }));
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
  const result = await page.evaluate(inspectBoundaries, standard);
  const ids = result.violations.map((item: { rule: string }) => item.rule);
  expect(ids).not.toContain("viewport-overflow");
  expect(ids).toEqual(expect.arrayContaining(["container-overflow", "stack-spacing", "stack-overlap", "overlay-bounds", "action-covered"]));
});

async function measureNavigation(page: Page, width: number, mobile: boolean, state: string) {
  const links = page.locator(".nav-item[data-nav-key]:visible");
  await expect(links).toHaveCount(mobile ? 5 : 6);
  const keys = await links.evaluateAll(items => items.map(item => item.getAttribute("data-nav-key")));
  const rows: unknown[] = [];
  for (const key of keys) {
    const link = page.locator(`.nav-item[data-nav-key="${key}"]`);
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    const active = page.locator(".page-content .page-slot.page-enter");
    await expect(active.locator(".ui-stack:visible").first()).toBeVisible();
    await expect(page.locator(".page-loading:visible")).toHaveCount(0);
    await waitForPanels(page);
    // Playwright 认为透明首帧已可见。只等待当前页面的入场动画，避开子元素的循环动画。
    await active.evaluate(async slot => {
      await Promise.allSettled(slot.getAnimations().map(animation => animation.finished));
      await document.fonts.ready;
    });
    await expect.poll(async () => {
      const result = await measureBoundaries(page);
      if (result.counts.containers < 2 || !result.counts.actions) return ["仅测到外壳，未测到当前页面的共享容器"];
      if (!result.violations.length) {
        const issues = accessibilityFailures(await page.evaluate(inspectContrast), await measureAccessibility(page, true));
        if (issues.length) return issues;
        const family = (mobile ? "h5/" : "pc/") + key;
        rows.push({ width, key, state, family, counts: result.counts, coverage: result.coverage, inventory: result.inventory, required: ["section", ...result.required] });
      }
      return result.violations;
    }, { message: state + " / " + width + "px / " + key, timeout: 3000 }).toEqual([]);
    if (auditViewports.some(v => v.name === "mobile-standard" && v.w === width)) {
      for await (const [index,sample] of expandedFilters(page)) {
        expect(sample.violations).toEqual([]);
        rows.push({...sample,width,key,state:"expanded",family:"h5/"+key+"/expanded/"+index});
      }
    }
  }
  const summary = summarizeCoverage(rows, navigationTargets(mobile));
  expect(summary.missing, state + " / " + width + "px 未测到的必检控件").toEqual([]);
  for (const kind of ["fonts", "heights", "gaps"]) expect(summary.counts[kind]).toBeGreaterThan(0);
  return { width, summary, rows };
}

test("PC 与 H5 主导航各默认页面不越界，操作中心点可命中", { tag: ["@mock-ui"] }, async ({ page }, info) => {
  const reports: { width:number, summary:unknown, rows:unknown[] }[] = [];
  test.slow(); // 按标准视口依次切换全部可见入口，保留每次渲染的独立等待上限。
  for (const {w:width,h:height} of auditViewports) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const { rows, summary } = await measureNavigation(page, width, width <= standard.viewport.narrow, "default");
    reports.push({ width, summary, rows });
    await writeFile(info.outputPath("ui-coverage.json"), JSON.stringify(reports, null, 2));
  }
  expect(summarizeCoverage(reports.flatMap(report => report.rows)).missing).toEqual([]);
  await info.attach("ui-coverage", { path: info.outputPath("ui-coverage.json"), contentType: "application/json" });
});

test("共享控件实际字号、高度和布局间距偏离规范时报告，隐藏控件不误报", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.setContent(`<style>
    .ui-stack {display:flex;flex-direction:column;gap:18px}
    .ui-filter-bar {display:flex;gap:15px}
    .ui-export-button {height:30px;font-size:12px}
  </style><main class="ui-stack"><div class="ui-filter-bar"><button class="ui-export-button">导出</button>
    <button class="ui-export-button" hidden>不可见</button></div><div>列表</div></main>`);
  const result = await page.evaluate(inspectBoundaries, standard);
  const rules = result.violations.map((item: {rule: string}) => item.rule);
  expect(rules).toEqual(expect.arrayContaining(["render-font", "render-height", "render-gap"]));
  expect(rules.filter((id: string) => id === "render-font")).toHaveLength(1);
  // 手机横屏时宽度超过 640px，AppShell 仍然启用 H5 布局。
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setContent('<html data-h5-period="day"><body><div class="ant-card-head-title" style="font-size:16px">标题</div></body></html>');
  expect((await page.evaluate(inspectBoundaries, standard)).violations).toContainEqual(
    expect.objectContaining({ rule: "render-font", actual: 16, expected: 15 }),
  );
});

test("对比度、触控和焦点按可见结果检查，不按组件类名跳过", { tag: ["@mock-ui"] }, async ({ page }) => {
  await page.setContent(`<style>
    button { width:16px; height:16px; padding:0; border:0 }
    .spaced { margin-inline:32px }
  </style>
  <span class="ant-tag" style="color:#eee">浅色状态</span>
  <div><button class="ant-pagination">前</button><button>后</button><button class="spaced">远</button></div>
  <div hidden><button>隐藏</button></div>`);
  const contrast = await page.evaluate(inspectContrast);
  expect(contrast.fails).toEqual(expect.arrayContaining([expect.objectContaining({ text: "浅色状态" })]));
  const targets = await measureAccessibility(page);
  expect(targets.tinyTargets.map((t: { text: string }) => t.text)).toEqual(["前", "后"]);
  expect(targets.spacedTargets).toHaveLength(1);
  await page.setContent(`<button><span aria-label="查询"></span></button>
    <button class="unnamed"><span aria-hidden="true" aria-label="装饰"></span></button>`);
  await expect(page.getByRole("button", { name: "查询" })).toBeVisible();
  expect((await measureAccessibility(page)).missingName).toEqual(["button.unnamed"]);
  await page.setContent(`<style>
    .proxy:focus-within { outline: 2px solid blue }
    input { opacity:0; outline:none }
  </style><div class="proxy"><div><div><div><div>
    <input class="ant-select-selection-search-input" aria-label="筛选">
  </div></div></div></div></div><input id="lost" aria-label="无反馈">`);
  await page.evaluate(captureFocusStyles);
  await page.locator(".proxy input").focus();
  expect(await page.evaluate(inspectFocus)).toMatchObject({ visible: true, focusRing: true });
  await page.evaluate(captureFocusStyles);
  await page.locator("#lost").focus();
  expect(await page.evaluate(inspectFocus)).toMatchObject({ visible: false, focusRing: false });

  await page.goto("/#/customers");
  const dates = page.locator(".ant-picker-range:visible").first().locator("input");
  await dates.first().focus();
  // 两次测量均等待外层光环结束，避免把第一次聚焦的动画当成内层切换反馈。
  await page.waitForTimeout(320);
  await page.evaluate(captureFocusStyles);
  await page.keyboard.press("Tab");
  await expect(dates.last()).toBeFocused();
  await page.waitForTimeout(320);
  expect(await page.evaluate(inspectFocus)).toMatchObject({ focusRing: true });
});

test("阻断永久裁切、遮挡输入框、标签字号覆盖和横向外边距叠加", { tag: ["@mock-ui"] }, async ({page}) => {
  await page.setContent(`
    <div style="height:10px;overflow:hidden"><button style="margin-top:50px">保存</button></div>
    <div style="position:relative"><input><div style="position:absolute;inset:0"></div></div>
    <div class="ant-modal-title" style="font-size:18px"><span style="font-size:10px">确认</span></div>
    <div class="ui-filter-bar" style="display:flex;gap:10px"><button>甲</button><button style="margin-left:20px">乙</button></div>
    <div class="ui-stat-row" style="display:grid;grid-template-columns:1fr 1fr;gap:0"><div>独立甲</div><div>独立乙</div></div>`);
  const {violations} = await page.evaluate(inspectBoundaries, standard);
  expect(violations.map((v:{rule:string}) => v.rule)).toEqual(expect.arrayContaining([
    "action-clipped", "action-covered", "render-font", "layout-spacing", "render-gap",
  ]));
  await page.setContent('<div class="ui-stat-row" style="display:flex;--stat-surface:joined;gap:0"><div style="border:1px solid">独立卡片</div><div>指标</div></div>');
  expect((await page.evaluate(inspectBoundaries, standard)).violations).toContainEqual(expect.objectContaining({ rule: "render-gap" }));
  await page.setContent('<div style="height:40px;overflow:auto"><div style="height:100px"></div><button>可滚动</button></div>');
  expect((await page.evaluate(inspectBoundaries, standard)).violations).toEqual([]);
});

test("常驻阴影不充当焦点环，深色文字也检查渐变暗端", { tag: ["@mock-ui"] }, async ({page}) => {
  await page.setContent('<main style="box-shadow:0 2px 4px gray"><button style="outline:none">按钮</button></main><div style="color:#111;background:linear-gradient(white,#111)">渐变</div>');
  await page.evaluate(captureFocusStyles);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(inspectFocus)).toMatchObject({focusRing:false});
  expect((await page.evaluate(inspectContrast)).review).toContainEqual(expect.objectContaining({ text: "渐变", ratio: 1 }));
  await page.setContent('<style>button{outline:none;background:white}button:focus{background:navy}</style><button>提交</button>');
  await page.evaluate(captureFocusStyles);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(inspectFocus)).toMatchObject({ focusRing: true });
  await page.setContent('<div style="color:white;background:linear-gradient(transparent,transparent),linear-gradient(#111,#222)">叠层</div>');
  expect((await page.evaluate(inspectContrast)).fails).toEqual([]);
});

test("双端浅深主题验收筛选展开、表单错误、详情抽屉和返回路径", { tag: ["@mock-ui"] }, async ({ page }, info) => {
  test.slow();
  // 固定在基准截图所在的晚间时段，避免跨午夜切换 H5 主题背景。
  await page.clock.setFixedTime(new Date(2026, 11, 29, 21, 0));
  // 和独立视觉验收的基准保持一致，截图时仍禁用动画。
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const evidence: unknown[] = [];
  const views: unknown[] = [];
  const expectedStates = auditStates;
  let build: string | null = null;
  for (const width of Object.keys(expectedStates).map(Number).reverse()) {
    const mobile = width <= standard.viewport.narrow;
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ["light", "dark", "black"]) {
      const key = (mobile ? "h5" : "pc") + "-" + theme;
      await page.goto("/");
      await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
      await page.reload();
      await page.goto("/#/customers");
      const identity = await page.evaluate(()=>document.querySelector<HTMLMetaElement>('meta[name="erp-ui-build"]')?.content ?? null);
      if (!views.length) build = identity;
      expect(identity).toBe(build);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "black" ? "dark" : theme);
      if (theme === "black") await expect(page.locator("html")).toHaveAttribute("data-dark-surface","black");
      const record = page.getByText("示例游戏", { exact: true }).first();
      await expect(record).toBeVisible();
      const check = async (state: string, overlay = false) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
          // 等待短时校验提示和弹窗入场结束，避免取到半透明的首帧。
          // rc-motion 在挂载后分帧设置动画起点和终点，首帧可能还没有 Animation 对象。
          for (let i = 0; i < 2; i++) {
            await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            const transitions = document.getAnimations().filter(animation =>
              animation.playState === "running" && animation.playbackRate > 0 &&
              (animation.effect?.getComputedTiming().endTime ?? Infinity) / animation.playbackRate <= 1000);
            await Promise.allSettled(transitions.map(animation => animation.finished));
          }
        });
        await expect.poll(async () => {
          const result = await measureBoundaries(page);
          if (!result.counts.containers || !result.counts.actions) return ["缺少容器或操作测量"];
          if (overlay && (!result.counts.overlays || !result.coverage.dialog)) return ["未测到浮层及标题"];
          const required = [...result.required, ...stateTargets(state,mobile)];
          const missing = required.filter(name => !result.coverage[name]);
          if (missing.length) return missing.map(name => "未测到 " + name);
          const contrast = await measureContrast(page,overlay ? "[role=dialog]" : true);
          if (!contrast.scanned) return ["未测到当前操作层文字"];
          const a11y = await measureAccessibility(page);
          const issues = accessibilityFailures(contrast,a11y);
          if (issues.length) return issues;
          if (!result.violations.length) {
            const boundaries = {...result,key,state,width,family:width + "/" + state,required};
            evidence.push(boundaries);
            views.push({theme,boundaries,contrast,a11y});
          }
          return result.violations;
        }, { message: key + " / " + state, timeout: 5000 }).toEqual([]);
      };
      await check("list");
      if (mobile) {
        const toggle = page.getByRole("button", { name: "筛选", exact: true });
        await toggle.click();
        await expect(page.getByRole("button", { name: "导出客户数据" })).toBeVisible();
        await check("expanded");
        await toggle.click();
      }
      const trigger = page.getByRole("button", { name: mobile ? "新建" : "新建客户", exact: true });
      if (mobile) await trigger.click();
      else {
        await trigger.focus();
        await page.keyboard.press("Enter");
      }
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      if (!mobile) {
        await expect(dialog.locator("#display_name")).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(dialog.locator("#source")).toBeFocused();
      }
      await check("create", true);
      const firstStop = dialog.locator("button:enabled,input:enabled:not([type=hidden]),textarea:enabled").filter({visible:true}).first();
      await firstStop.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(firstStop).toBeFocused();
      await dialog.getByRole("button", { name: "建档" }).click();
      await expect(dialog.getByText("请输入客户名字", { exact: true }).first()).toBeVisible();
      await check("validation", true);
      const screenshot = { animations: "disabled", caret: "hide" } as const;
      await info.attach(key + "-validation", { body: await dialog.screenshot(screenshot), contentType: "image/png" });
      if (theme !== "black") await compareVisual(dialog, key + "-validation");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      if (!mobile) await expect(trigger).toBeFocused();
      if (mobile) {
        await record.click();
        const back = page.getByRole("button", { name: "返回客户列表" });
        await expect(back).toBeVisible();
        await check("detail");
        await back.click();
      } else {
        await page.getByRole("button", { name: "详情", exact: true }).first().click();
        await expect(dialog.getByRole("heading", { name: "示例游戏" })).toBeVisible();
        await check("drawer", true);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
      await expect(record).toBeVisible();
      if (!mobile) {
        await page.locator(".nav-item").filter({ hasText: "业务中心" }).first().click();
        await page.getByRole("tab", { name: "订单台账" }).click();
        await page.locator(".ui-export-button:visible").click();
        await page.getByText("自定义导出模板（CSV）", { exact: true }).click();
        await expect(dialog.getByLabel("导出模板名称")).toBeVisible();
        await check("template", true);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
    }
  }
  const {statusCounts,ruleCoverage:rules,inventory} = summarizeViews(views);
  const summary = summarizeCoverage(evidence, ["dialog", "search", "toggle", "select", "filter", "stat", "field"]);
  expect(inventory.interaction.validation.missing).toBe(0);
  expect(statusCounts["违规"] + statusCounts["未覆盖"]).toBe(0);
  await writeFile(info.outputPath("ui-states.json"), JSON.stringify({ build, expectedStates, summary, evidence, views, statusCounts, rules, inventory }, null, 2));
  await info.attach("ui-states", { path: info.outputPath("ui-states.json"), contentType: "application/json" });
  expect(summary.missing).toEqual([]);
});

test("可操作矩形完整可见，覆盖层按实际叠放顺序检查", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setContent(`<div style="width:110px;overflow:hidden"><button style="width:200px">保存</button></div>
    <button style="pointer-events:none">提交</button><button style="position:fixed;left:-500px">确认</button>
    <div class="ui-stat-row" style="display:flex;gap:14px"><span>一</span><span style="transform:translateX(-10px)">二</span></div>`);
  const rules = async () => (await measureBoundaries(page)).violations.map((v: {rule:string}) => v.rule);
  expect.soft(await rules()).toEqual(expect.arrayContaining(["action-clipped","action-unreachable","action-outside","layout-spacing"]));
  await page.setContent('<div class="ui-stat-row" style="display:flex;gap:14px"><span>一</span><span style="transform:translateX(10px)">二</span></div>');
  expect.soft(await rules()).toContain("layout-spacing");
  await page.setContent(`<div role="dialog" style="position:fixed;inset:0;background:white;z-index:200"><button>上层</button></div>
    <div role="dialog" style="position:fixed;inset:0;background:white;z-index:100"><button>下层</button></div>`);
  expect.soft(await rules()).toEqual([]);
  await page.setContent('<div role="dialog"><div role="dialog" style="position:fixed;right:-80px;width:160px">嵌套内容</div></div>');
  expect.soft(await rules()).toContain("overlay-bounds");
  await page.setContent('<div style="width:110px;overflow:auto"><div style="width:280px;text-align:right"><button>可达</button></div></div>');
  expect(await rules()).toEqual([]);
  expect(await page.locator("body > div").evaluate(el => el.scrollLeft)).toBe(0);
});

test("文字对比度合成祖先透明度，图片和伪元素背景单列复核", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setContent(`<main style="background:white;color:black"><div style="opacity:.1"><span>透明文字</span></div>
    <span style="color:color(srgb 0.94 0.92 0.93 / .9)">混合文字</span>
    <style>.scene::after {content:"";position:absolute;inset:0;background:linear-gradient(black,gray)}</style>
    <div class="scene" style="position:relative;color:white"><span>插画标题</span></div></main>`);
  const result = await page.evaluate(inspectContrast);
  expect.soft(result.fails.map((v:{text:string}) => v.text)).toEqual(["透明文字","混合文字"]);
  expect(result.review).toEqual(expect.arrayContaining([expect.objectContaining({text:"插画标题"})]));
});

test("触屏横屏与电脑同尺寸按真实媒体条件切换，深色选中页码可读", { tag: "@mock-ui" }, async ({ browser, baseURL }, info) => {
  test.slow();
  for (const hasTouch of [true, false]) {
    const context = await browser.newContext({ baseURL, hasTouch, isMobile: hasTouch, serviceWorkers: "block", viewport: {width:844,height:390} });
    try {
      await installUiMock({ context }, info);
      const tab = await context.newPage();
      await tab.addInitScript(() => localStorage.setItem("heijin-theme-mode","dark"));
      await tab.goto("/");
      await expect(tab.locator(".nav-item:visible")).toHaveCount(hasTouch ? 5 : 6);
      for (const key of ["business","customers"]) {
        await tab.locator('[data-nav-key="'+key+'"]:visible').click();
        const search = tab.locator(".ui-filter-search input:visible, .ui-search-field input:visible").first();
        await expect(search).toBeVisible();
        await expect(tab.locator(".ant-pagination-item-active a:visible").first()).toBeVisible();
        expect.soft(await search.evaluate(el => Math.round(parseFloat(getComputedStyle(el).fontSize)))).toBe(hasTouch ? 16 : 14);
        const contrast = await tab.evaluate(inspectContrast);
        expect.soft(contrast.fails.filter((f:{tag:string}) => f.tag === "a")).toEqual([]);
      }
      if (!hasTouch) {
        await tab.setViewportSize({width:390,height:844});
        await tab.goto("/#/settings");
        const menu = tab.locator(".h5-page-menu__link:visible").first();
        await menu.hover();
        await menu.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(a => a.finished)); });
        const result = await tab.evaluate(inspectContrast);
        expect(result.fails.filter((f:{cls:string}) => f.cls.includes("h5-menu-label"))).toEqual([]);
      }
    } finally { await context.close(); }
  }
});

test("分页偏好、临时切换和清除后页码与实际请求一致", { tag: "@mock-ui" }, async ({ page }) => {
  const example = uiResponse("customers", new URLSearchParams()) as {items: {id:number}[]};
  const requests: string[] = [];
  let saved: number | null = 20;
  await page.route("**/api/list-columns**", route => route.fulfill({ json: saved
    ? [{ code: "CUSTOMER", columns: [], view: {widths:{}, marks:{}, keywords:[], page_size: saved, sort_desc:true} }] : [] }));
  await page.route(/\/api\/customers\?/, route => {
    const query = new URL(route.request().url()).searchParams;
    const limit = Number(query.get("limit")), offset = Number(query.get("offset"));
    requests.push(limit + "/" + offset);
    return route.fulfill({ json: { items: example.items, total: 75, limit, offset } });
  });
  await page.goto("/#/customers");
  const pager = page.locator(".ant-pagination:visible").first();
  const verify = async (size:number, current:number) => {
    await expect.poll(() => requests.at(-1)).toBe(size + "/" + (current-1)*size);
    await expect(pager.locator(".ant-pagination-item-active")).toHaveText(String(current));
    await expect(pager.locator(".ant-pagination-options")).toContainText(size + " 条/页");
  };
  await verify(20,1);
  await compareVisual(pager, "pagination-preference");
  await pager.locator(".ant-pagination-item-2").click();
  await verify(20,2);
  await pager.locator(".ant-select-selector").click();
  await page.locator(".ant-select-item-option:visible").filter({hasText:/^10\s*条/}).click();
  await verify(10,2);
  await page.locator('[data-nav-key="business"]').click();
  await expect(page).toHaveURL(/business/);
  await page.locator('[data-nav-key="customers"]').click();
  await verify(10,2);
  await page.reload();
  await verify(20,1);
  saved = null;
  await page.reload();
  await verify(10,1);
});

test("登记表按容器宽度降列，受配置上限约束且底部操作完整", { tag: "@mock-ui" }, async ({ page }, info) => {
  const css = (file: string) => readFile(path.resolve(path.dirname(info.file), "../../../frontend/src/shared/ui/modals", file), "utf8");
  const styles = (await Promise.all([css("BusinessRegistrationForm.css"), css("desktop/DesktopModal.css")])).join("\n");
  await page.setContent(`<!doctype html><style>${styles}</style>
    <div class="ant-modal-body"><section>
      <form class="business-registration-form"><label>账户</label><label>金额</label>
      <label>日期</label><label>备注</label><button type="submit" class="ant-btn">保存</button></form>
    </section></div>`);
  for (const cap of [4,3,2,1]) {
    const mode = "4x5";
    await page.locator("body").evaluate((el, limit) => el.className = "desktop-form-dialog business-registration-modal pc-modal-columns-" + limit, cap);
    await page.locator("section").evaluate((el, value) => el.className = "business-form-layout-" + value,mode);
    for (const width of [1041,1040,1039,961,960,959,761,760,759,521,520,519,1041]) {
      const expected = Math.min(cap, width <= 520 ? 1 : width < 760 ? 2 : width < 1040 ? 3 : 4);
      const geometry = await page.locator("body > div").evaluate((box,w) => {
        box.style.width = w+"px";
        const form = box.querySelector("form")!;
        const footer = box.querySelector("button")!.getBoundingClientRect();
        return [getComputedStyle(form).gridTemplateColumns.split(" ").length, form.scrollWidth <= box.clientWidth,
          Math.abs(footer.width - box.clientWidth) <= 1, footer.bottom <= innerHeight];
      }, width);
      expect(geometry,mode+" "+width).toEqual([expected,true,true,true]);
    }
  }
});

test("周期报表双主题验证长金额、负值、缺失、零值、键盘读数和空态恢复", { tag: "@mock-ui" }, async ({page}) => {
  test.slow();
  const panel = uiResponse("reports/monthly-pnl", new URLSearchParams()) as {items:object[],total:object};
  const values = ["-39000.00","0.00",null,"123456789.98"];
  let empty = false;
  await page.route("**/api/reports/monthly-pnl**", route => route.fulfill({json:{
    total: { ...panel.total, net_profit: empty ? "0" : "123456789.98", operating_profit: empty ? "0" : "-39000.00" },
    items: empty ? [] : values.flatMap((amount,i) => amount === null ? [] : [{ ...panel.items[0],month:"2026-0"+(i+1),
      net_profit:amount, operating_profit:amount,order_profit:amount, studio_net:"0.00" }]),
  }}));
  for (const width of [1440,390,360]) {
    for (const theme of ["light","dark"]) {
      await page.setViewportSize({width,height:900});
      await page.goto("/");
      await page.evaluate(value => localStorage.setItem("heijin-theme-mode",value),theme);
      await page.reload();
      await page.goto("/#/operations");
      await page.getByText("经营损益",{exact:true}).first().click();
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      const plot = page.getByRole("img",{ name:"净利润趋势" });
      await expect(plot).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const report = page.locator(".profit-trend:visible").first();
      const readout = report.locator('[aria-live="polite"]').first();
      const records = page.locator(".h5-period-records:visible").first();
      for (const text of ["2026-04","-39,000.00","0.00","123,456,789.98"]) await expect(records).toContainText(text);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      const stats = page.locator(".ui-stat-row:visible").first();
      await expect(stats).toContainText("123,456,789.98");
      if (width < 640) {
        const edges = await stats.locator(".ui-stat__value").evaluateAll(items => items.map(item=>{
          const range = document.createRange(); range.selectNodeContents(item);
          const r = range.getBoundingClientRect(), box = item.closest(".ui-stat")!.getBoundingClientRect();
          return {right:r.right, inside:r.left >= box.left-1 && r.right <= box.right+1};
        }));
        expect(edges).toHaveLength(4);
        expect.soft(edges.every(v=>v.inside),JSON.stringify(edges)).toBe(true);
        expect.soft(Math.abs(edges[1].right-edges[3].right)).toBeLessThanOrEqual(1);
      }
      if (width !== 360) {
        await plot.scrollIntoViewIfNeeded();
        await page.mouse.move(1, 1);
        await compareVisual(report, "trend-" + width + "-" + theme);
      }
      await plot.focus();
      for (const [key,text] of [["Home","-39,000.00"],["ArrowRight","0.00"],["ArrowRight","123,456,789.98"]]) {
        await plot.press(key);
        await expect(readout).toContainText(text);
        await expect(readout).toContainText("元");
      }
      await plot.press("Escape");
      if (width === 1440) {
        await plot.hover({ position:{x:3,y:50} });
        await expect(readout).toContainText("-39,000.00");
        await report.getByText("工作室净收支", { exact:true }).first().click();
        const zero = report.getByRole("img", { name: "工作室净收支趋势" });
        await zero.press("End");
        await expect(readout).toContainText("0.00");
        await expect(report).not.toContainText(/NaN|Infinity/);
      }
      if (width === 390) {
        const detail = records.getByRole("button", { name: "-39,000.00", exact: true }).first();
        await detail.click();
        await page.getByRole("button", { name: "返回月度损益" }).click();
        await expect(detail).toBeFocused();
        await expect(plot).toBeVisible();
        empty = true;
        await page.getByRole("button",{name:"上期", exact:true}).first().click();
        await expect(page.getByText("所选区间无数据",{exact:true}).first()).toBeVisible();
        await expect(plot).toBeHidden();
        empty = false;
        await page.getByRole("button",{name:"本期",exact:true}).first().click();
        await expect(plot).toBeVisible();
      }
    }
  }
});

test("多点命中、并列浮层、控件尺寸和标题截断按实际可见区域检查", { tag: "@mock-ui" }, async ({ page }) => {
  const rules = async (body: string) => {
    await page.setContent("<!doctype html>" + body);
    return (await measureBoundaries(page)).violations.map((v: { rule: string }) => v.rule);
  };
  expect.soft(await rules('<button style="width:180px;height:40px">操作</button><i style="position:fixed;inset:0 auto auto 0;width:80px;height:60px;background:gray"></i>')).toContain("action-covered");
  expect.soft(await rules('<button style="width:180px;height:40px">保存</button><button style="position:fixed;top:0;left:0;width:60px;height:50px">返回</button>')).toContain("action-covered");
  expect(await rules('<div style="position:relative"><button aria-describedby="summary" style="width:200px;height:44px">详情</button><div id="summary"><a href="#edit" style="position:absolute;left:5px;top:5px;width:60px;height:32px">编辑</a></div></div>')).toEqual([]);
  expect.soft(await rules('<div role="dialog" style="position:fixed;left:0;z-index:2"><button>可用</button></div><div role="dialog" style="position:fixed;right:0;z-index:1"><button style="pointer-events:none">不可用</button></div>')).toContain("action-unreachable");
  for (const role of ["listbox", "menu", "tooltip"]) {
    expect.soft(await rules('<div role="' + role + '" style="position:fixed;right:-40px;width:120px">选项</div>')).toContain("overlay-bounds");
  }
  expect.soft(await rules('<div class="ant-picker-dropdown" style="position:fixed;top:-10px">日期</div>')).toContain("overlay-bounds");
  expect.soft(await rules('<div class="ui-card-heading" style="overflow:hidden;width:20px;white-space:nowrap">不能丢失标题</div>')).toContain("text-clipped");
  expect.soft(await rules('<h2 aria-describedby="absent" style="overflow:hidden;width:20px;white-space:nowrap">缺失说明</h2>')).toContain("text-clipped");
  expect(await rules('<h2 title="完整标题" style="overflow:hidden;width:20px;white-space:nowrap">完整标题</h2>')).toEqual([]);
  const row = (left: number) => '<div role="listitem" style="position:relative;padding-left:50px"><img alt="" style="position:absolute;left:' + left + 'px;width:40px;height:40px"><b>编号与金额</b></div>';
  expect.soft(await rules(row(55))).toContain("image-text-overlap");
  expect(await rules(row(0))).toEqual([]);
  expect.soft(await rules('<button class="ant-pagination-next" style="height:10px">下页</button>')).toContain("render-height");
  expect.soft(await rules('<div class="ui-desktop-toolbar"><div class="ui-filter-search" style="width:190px;height:36px;border-radius:55px"><input></div></div>')).toEqual(expect.arrayContaining(["render-radius","render-width"]));
  expect.soft(await rules('<button style="opacity:0">操作</button>')).toContain("action-invisible");
  expect(await rules('<div hidden><button>不参与</button></div><button><span>操作</span></button>')).toEqual([]);
});

test("输入值、占位符及交互语义缺陷必须报告，复杂背景独立复核", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setContent('<style>input,input::placeholder{color:#bbb;background:white}</style><input value="机密内容"><input placeholder="搜姓名"><button aria-label="  "></button><div role="radio" style="width:40px;height:30px"></div>');
  const contrast = await page.evaluate(inspectContrast);
  expect.soft(contrast.fails).toHaveLength(2);
  expect.soft(JSON.stringify(contrast)).not.toContain("机密内容");
  expect.soft((await measureAccessibility(page)).missingName).toEqual(expect.arrayContaining(["button.","div."]));
  await page.setContent('<textarea>机密内容</textarea><button aria-hidden="true">可聚焦</button><input type="submit" value="提交">');
  const audit = await measureAccessibility(page);
  expect(audit.missingName).toEqual(["textarea."]);
  expect(audit.hiddenFocusable).toEqual(["button."]);
  await page.setContent('<div><div data-sentinel="start" aria-hidden="true" tabindex="0"></div><div role="dialog"><button>确定</button></div><div data-sentinel="end" aria-hidden="true" tabindex="0"></div></div>');
  expect((await measureAccessibility(page)).hiddenFocusable).toEqual(["div.","div."]);
  expect(JSON.stringify(audit)).not.toContain("机密内容");
});

test("真实登记弹窗拖动与缩放不出屏，最大化还原保留内容", { tag: "@mock-ui" }, async ({page}) => {
  await page.setViewportSize({width:1440, height:900});
  await page.goto("/#/business");
  await page.getByRole("button",{name:"新建订单"}).click();
  const create = page.getByRole("menuitem",{name:"新建回收订单"});
  await expect(create).toBeVisible();
  await waitForStableLayout(page);
  const trigger = page.getByRole("button", { name: "新建订单" });
  const buttonBox = await trigger.boundingBox();
  const menuBox = await page.getByRole("menu").boundingBox();
  expect(menuBox!.y).toBeGreaterThanOrEqual(buttonBox!.y + buttonBox!.height);
  await expect.poll(async () => (await measureBoundaries(page)).violations).toEqual([]);
  await create.click();
  const dialog = page.getByRole("dialog").first();
  const windowBox = page.locator(".ant-modal:visible").first();
  const bounds = () => windowBox.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [r.left,r.top,innerWidth-r.right,innerHeight-r.bottom];
  });
  const inside = async () => expect.poll(async () => Math.min(...await bounds())).toBeGreaterThanOrEqual(-1);
  await expect(dialog).toBeVisible();
  const maximize = page.getByRole("button",{name:"最大化",exact:true});
  await expect(maximize).toBeVisible();
  await expect.poll(async () => (await measureBoundaries(page)).violations).toEqual([]);
  const original = await windowBox.evaluate(el=>el.offsetWidth);
  await maximize.click();
  const restore = page.getByRole("button",{name:"还原窗口",exact:true});
  await expect(restore).toBeVisible();
  await expect.poll(() => windowBox.evaluate(el=>el.offsetWidth)).toBeGreaterThan(original);
  await inside();
  await restore.click();
  await expect.poll(() => windowBox.evaluate(el=>el.offsetWidth)).toBe(original);
  const move = async (selector: string, x: number, y: number) => {
    const target = windowBox.locator(selector);
    await target.hover();
    await page.mouse.down();
    await page.mouse.move(x,y,{steps:5});
    await page.mouse.up();
    await inside();
  };
  await move(".resizable-modal__drag-handle", 1, 1);
  await expect.poll(() => windowBox.evaluate(el => el.style.position)).toBe("fixed");
  await move(".resizable-modal__resize-handle--e", 730, 360);
  await expect.poll(() => windowBox.evaluate(el=>el.offsetWidth)).toBeLessThan(original);
  await move(".resizable-modal__resize-handle--se", 1439,899);
  await page.setViewportSize({width:880,height:610});
  await inside();
  await expect.poll(async () => (await measureBoundaries(page)).violations).toEqual([]);
});

test("工具栏搜索排在日期和其他筛选条件之前", { tag: "@mock-ui" }, async ({ page }) => {
  async function searchFirst(label: string, toolbar: string) {
    const search = page.locator(`input[aria-label="${label}"]:visible`);
    await expect(search).toBeVisible();
    const position = await search.evaluate((input, selector) => {
      const bar = input.closest(selector)!;
      const field = input.closest(".ui-filter-search, .ui-search-field")!;
      const rect = field.getBoundingClientRect();
      const bounds = bar.getBoundingClientRect();
      const style = getComputedStyle(bar);
      return {
        first: bar.querySelector("input, button, select") === input,
        left: Math.abs(rect.left - bounds.left - parseFloat(style.paddingLeft)),
        top: Math.abs(rect.top - bounds.top - parseFloat(style.paddingTop)),
      };
    }, toolbar);
    expect(position.first, label).toBe(true);
    expect(Math.max(position.left, position.top), label).toBeLessThanOrEqual(1);
  }
  for (const width of [1366, 641, 640, 390]) {
    const mobile = width <= 640;
    await page.goto("about:blank");
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/funds?tab=cashflows");
    await searchFirst("流水搜索", mobile ? ".ui-h5-list-query" : ".ui-desktop-toolbar");
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析", exact: true }).click();
    await page.getByRole("tab", { name: "订单利润", exact: true }).click();
    if (mobile) await page.getByRole("button", { name: "筛选", exact: true }).click();
    await searchFirst("订单号搜索", ".ui-filter-bar");
    if (mobile) {
      await page.goto("/#/settings/config-center/field/form-fields");
    } else {
      await page.goto("/#/settings");
      await page.getByRole("tab", { name: "配置中心" }).click();
      await page.getByRole("button", { name: "表单字段", exact: true }).click();
    }
    await searchFirst("搜索字段", ".order-form-fields__toolbar");
    if (mobile) await page.goto("/#/settings/ai-configuration");
    else await page.getByRole("tab", { name: "AI 配置" }).press("Enter");
    await page.getByRole("tab", { name: "专项训练" }).click();
    await page.getByRole("tab", { name: "描述训练" }).click();
    await searchFirst("搜索专项样本", mobile ? ".ant-space" : ".ui-desktop-toolbar");
  }
});

test("微信批量分析任务区使用区块间距", { tag: "@mock-ui" }, async ({ page }) => {
  await page.route("**/api/wechat/conversations*", route => route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } }));
  await page.setViewportSize({ width: 1366, height: 844 });
  await page.goto("/#/workbench/acquisition");
  const tasks = page.getByRole("region", { name: "批量分析任务" });
  await expect(tasks).toBeVisible();
  await expect(tasks).toHaveCSS("gap", standard.gaps.section[0] + "px", { timeout: 2000 });
});

test("对账就绪后提前加载弹窗代码和配置，点击前不请求对账预览", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  const config: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    requests.push(url.pathname);
    if (url.searchParams.get("order_type_code") === "FUNDRECON") config.push(url.pathname);
  });
  await page.goto("/#/funds?tab=reconciliations");
  const open = page.getByRole("button", { name: "新增对账", exact: true });
  await expect(open).toBeEnabled();
  await expect.poll(() => requests.some(path => /\/ReconciliationModal-[^/]+\.js$/.test(path)), { timeout: 4000 }).toBe(true);
  const paths = ["/api/order-form-fields", "/api/order-form-fields/device-layouts", "/api/order-form-fields/section-labels"];
  await expect.poll(() => [...config].sort(), { timeout: 2500 }).toEqual(paths);
  expect(requests).not.toContain("/api/reconciliations/preview");
  await open.click();
  await expect(page.getByRole("dialog", { name: "新增资金对账" })).toBeVisible();
  expect([...config].sort()).toEqual(paths);
});

test("工具栏搜索框同宽，窄窗与手机首行保留相邻控件", { tag: "@mock-ui" }, async ({ page }) => {
  await page.route("**/api/list-columns*", route => route.fulfill({ json: [{
    code: "LEDGER", label: "订单台账", columns: [{ key: "order_no", label: "订单号", locked: true, is_visible: true, sort_order: 0 }],
  }] }));
  await page.route("**/api/wechat/conversations*", route => route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } }));
  for (const width of [1440, 641, 640, 390, 320]) {
    const mobile = width <= 640;
    await page.goto("about:blank");
    await page.setViewportSize({ width, height: 844 });
    async function check(name: string, neighbor?: string) {
      const input = page.locator('input[aria-label="' + name + '"]:visible');
      await expect(input).toBeVisible();
      const size = await input.evaluate((node, selector) => {
        const rect = node.closest(".ui-filter-search,.ui-search-field")!.getBoundingClientRect();
        const sameRow = !selector || Array.from(document.querySelectorAll(selector)).some(other => {
          const box = other.getBoundingClientRect();
          return box.width && box.x >= rect.right && Math.abs(box.y + box.height / 2 - rect.y - rect.height / 2) < 2;
        });
        return [rect.width, Math.round(rect.height), Boolean(sameRow)];
      }, neighbor);
      expect.soft(size, width + " " + name).toEqual([mobile ? Math.min(256, width / 2 - 32) : 256, 36, true]);
    }
    await page.goto("/#/business");
    await check("搜索库存账号", mobile ? ".ui-filter-toggle" : ".ant-picker-range");
    await page.goto("/#/funds?tab=cashflows");
    await check("流水搜索", mobile ? ".ui-filter-toggle" : ".ant-picker-range");
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析", exact: true }).click();
    await page.getByRole("tab", { name: "订单利润", exact: true }).click();
    if (mobile) await page.getByRole("button", { name: "筛选", exact: true }).click();
    await check("订单号搜索", mobile ? ".ui-time-order" : ".ant-picker-range");
    await page.goto("/#/workbench/acquisition");
    await check("搜索会话", ".ui-search-field");
    await check("搜索聊天内容");
    if (mobile) await page.goto("/#/settings/config-center/field/list-columns");
    else {
      await page.goto("/#/settings");
      await page.getByRole("tab", { name: "配置中心" }).click();
      await page.getByRole("button", { name: "列表字段", exact: true }).click();
    }
    await check("搜索列表字段", ".list-columns__filters .ant-select");
    await expect(page.locator(".list-columns__filters + .list-columns__toolbar:visible")).toBeVisible();
    if (mobile) await page.goto("/#/settings/config-center/field/form-fields");
    else await page.getByRole("button", { name: "表单字段", exact: true }).click();
    await check("搜索字段", ".order-form-fields__search button");
    if (mobile) await page.goto("/#/settings/config-center/sequence/sequences");
    else await page.getByRole("button", { name: "编号序列", exact: true }).click();
    await check("搜索编号序列", ".sequences-panel [role=status]");
    if (mobile) await page.goto("/#/settings/business-dictionary");
    else await page.getByRole("tab", { name: "业务字典", exact: true }).press("Enter");
    await check("搜索业务字典", ".dictionary-search [role=status]");
  }
});

test("工具栏随侧栏、双倍缩放等效视口和极窄屏重排，长查询与清空后仍可操作", { tag: "@mock-ui" }, async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await page.goto("/#/customers");
  const query = page.locator(".ui-filter-search input:visible").first();
  await query.fill("长文本ABC0123456789".repeat(12));
  const check = async () => expect.poll(async () => {
    const result = await measureBoundaries(page);
    return result.coverage.searchText && result.counts.actions ? result.violations : ["未测到搜索与操作"];
  }).toEqual([]);
  await check();
  for (const name of ["收起侧栏","展开侧栏"]) {
    await page.getByRole("button",{name,exact:true}).click();
    await check();
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 720, height: 450, deviceScaleFactor: 2, mobile: false, screenWidth: 1440, screenHeight: 900,
  });
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([720, 450, 2]);
  await check();
  await query.clear();
  await check();
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await cdp.detach();
  for (const [width,height] of [[320,640],[1440,900]]) {
    await page.setViewportSize({width,height});
    await expect(page.locator(".nav-item:visible")).toHaveCount(width <= 640 ? 5 : 6);
    await query.fill("长查询1234567890".repeat(10));
    await check();
    await query.clear();
    await check();
  }
});

test("窄屏台账卡片的图标与编号金额分离，摘要链接和详情均可操作", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/business");
  await page.getByRole("tab", { name: "订单台账" }).click();
  const rows = page.locator(".h5-card-row:visible");
  await expect(rows.first()).toBeVisible();
  for await (const [,sample] of expandedFilters(page)) {
    expect(sample.coverage.expanded).toBeGreaterThan(0);
    expect(sample.violations).toEqual([]);
  }
  for (const width of [390, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(rows.locator("a[href]").first()).toBeVisible();
    await expect(rows.locator("button").first()).toBeVisible();
    if (width > 350) await expect(rows.locator(".game-icon:visible").first()).toBeVisible();
    const linked = rows.filter({has: page.locator(".h5-card-button--linked")})
      .filter({has: page.locator(".orders-h5-row__customers a")}).first();
    await expect(linked).toBeVisible();
    const detail = await linked.locator(".h5-card-trigger").boundingBox();
    const customer = await linked.locator(".orders-h5-row__customers a").first().boundingBox();
    expect(detail!.y + detail!.height).toBeLessThanOrEqual(customer!.y + 1);
    await expect.poll(async () => {
      const result = await measureBoundaries(page);
      if (width > 350 && !result.counts.images) return ["未测到图标"];
      return result.violations;
    }, { timeout: 4000 }).toEqual([]);
  }
});

test("共享表单与图标统计卡按实际尺寸和文字层级验收", { tag: "@mock-ui" }, async ({ page }) => {
  for (const width of [1440,390]) {
    await page.setViewportSize({width, height:844});
    await page.setContent('<form class="business-registration-form"><div class="ant-form-item-label"><label style="font-size:9px">姓名</label></div><input class="ant-input" style="height:21px;font-size:10px;border-radius:40px" aria-label="姓名"></form>');
    const measurement = await measureBoundaries(page);
    expect.soft(measurement.violations.map((v:{rule:string}) => v.rule)).toEqual(expect.arrayContaining(["render-height","render-font","render-radius"]));
    expect.soft(measurement.coverage.formLabel).toBe(1);
    expect.soft(measurement.coverage.formControl).toBe(1);
    expect.soft(new Set(measurement.instanceIds.formControl).size).toBe(1);
    expect.soft(measurement.inventory.component).toMatchObject({formControl:1,formLabel:1,formPair:1});
  }
  await page.setContent('<div class="ui-stat-row" style="display:flex;gap:8px"><div class="ui-stat" style="height:60px;padding:4px"><svg data-kind="stat" width="20" height="20"></svg>在库</div></div>');
  expect((await measureBoundaries(page)).violations.map((v:{rule:string}) => v.rule)).toEqual(expect.arrayContaining(["render-height","render-padding","render-radius"]));
  await page.locator(".ui-stat-row").evaluate(el => el.style.setProperty("--stat-surface","joined"));
  expect((await measureBoundaries(page)).coverage.illustratedStat).toBe(0);
  await page.locator(".ui-stat").evaluate(el => el.style.border = "1px solid");
  expect((await measureBoundaries(page)).coverage.illustratedStat).toBe(1);
});

test("非模态窗口部分相交仍测下层，图标遮字和祖先裁切不能被无关说明抵消", { tag: "@mock-ui" }, async ({ page }) => {
  const rules = async (html:string) => {
    await page.setContent("<!doctype html>" + html);
    return (await measureBoundaries(page)).violations.map((v:{rule:string}) => v.rule);
  };
  const layers = '<div role="dialog" style="position:fixed;left:20px;width:200px;height:200px;z-index:1"><button style="pointer-events:none">保存</button></div><div role="dialog" style="position:fixed;left:219px;width:120px;z-index:2"><button>确认</button></div>';
  expect.soft(await rules(layers)).toContain("action-unreachable");
  expect.soft(await rules(layers.replace('role="dialog" style="position:fixed;left:219px','role="dialog" aria-modal="true" style="position:fixed;left:219px'))).toEqual([]);
  for (const icon of ['<svg aria-hidden="true" width="44" height="24"><rect width="44" height="24"/></svg>','<span class="anticon">★</span>']) {
    expect.soft(await rules('<li style="position:relative"><span style="position:absolute;pointer-events:none">'+icon+'</span><b>编号与金额</b></li>')).toContain("image-text-overlap");
  }
  expect(await rules('<li><svg width="30" height="20" style="position:absolute"></svg><span style="display:block;overflow:hidden;width:1px;height:1px;clip-path:inset(50%)">读屏说明</span></li>')).toEqual([]);
  expect.soft(await rules('<h2 title="其他" style="width:30px;white-space:nowrap;overflow:hidden">关键标题很长</h2>')).toContain("text-clipped");
  expect.soft(await rules('<div style="width:40px;overflow:hidden"><h2 style="width:max-content">关键标题很长</h2></div>')).toContain("text-clipped");
  expect.soft(await rules('<div style="width:60px;overflow:hidden"><div style="width:150px" role="tooltip">说明</div></div>')).toContain("overlay-clipped");
  expect(await rules('<h2 aria-describedby="hint" style="width:30px;white-space:nowrap;overflow:hidden">完整标题</h2><span id="hint">完整标题说明</span>')).toEqual([]);
});

test("键盘语义与触控间距按可达区域检查，文本填充色参与对比度", { tag: "@mock-ui" }, async ({ page }) => {
  await page.setContent('<div role="button">保存</div><button aria-hidden="true" style="opacity:0">取消</button><input aria-label="数量" value="5" style="color:black;background:white;-webkit-text-fill-color:#eee">');
  const issues = accessibilityFailures(await page.evaluate(inspectContrast),await measureAccessibility(page));
  expect.soft(issues.map((v:{rule:string}) => v.rule)).toEqual(expect.arrayContaining(["contrast","keyboard-unreachable","hidden-focusable"]));
  await page.setContent('<div style="height:100px;overflow:auto"><div style="height:130px"></div><button style="width:18px;height:20px">A</button><div style="height:200px"></div></div><button style="position:fixed;top:130px;left:0;width:100px;height:40px">B</button>');
  expect.soft((await measureAccessibility(page)).tinyTargets).toEqual([]);
  expect(await page.locator("body > div").evaluate(el=>el.scrollTop)).toBe(0);
});

test("触屏横屏三种主题逐入口核对边界与可操作性，跟随系统切换立即生效", { tag: "@mock-ui" }, async ({ browser, baseURL }, info) => {
  test.slow();
  const context = await browser.newContext({
    baseURL, hasTouch: true, isMobile: true, serviceWorkers: "block", viewport: { width: 844, height: 390 },
  });
  try {
    await installUiMock({ context }, info);
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "system"));
    await page.reload();
    const html = page.locator("html");
    await expect(page.locator(".nav-item:visible")).toHaveCount(5);
    const reports = [];
    for (const theme of ["light", "dark", "black"] as const) {
      if (theme === "black") {
        await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "black"));
        await page.reload();
        await expect(html).toHaveAttribute("data-dark-surface", "black");
        await page.emulateMedia({ colorScheme: "light" });
      } else {
        await page.emulateMedia({ colorScheme: theme });
        await expect(html).not.toHaveAttribute("data-dark-surface", "black");
      }
      await expect(html).toHaveAttribute("data-theme", theme === "black" ? "dark" : theme);
      reports.push(await measureNavigation(page, 844, true, theme));
    }
    expect(summarizeCoverage(reports.flatMap(report => report.rows)).missing).toEqual([]);
    await info.attach("ui-landscape", { body: JSON.stringify(reports), contentType: "application/json" });
  } finally {
    await context.close();
  }
});

test("字段实距、分层和可见标签按控件逐对核对", { tag: "@mock-ui" }, async ({page}) => {
  for (const [width, group, label, input] of [
    [1440,"business-registration-section__fields",14,14],
    [390,"business-registration-section__fields",15,15],
    [390,"business-registration-group__fields",13,13],
    [390,"business-registration-field",12,12],
    [390,"h5-create-form",13,14],
  ] as const) {
    await page.setViewportSize({width,height:844});
    const html = `<form class="business-registration-form"><div class="${group}"><div class="ant-form-item-row" style="display:flex;align-items:center;gap:8px"><div class="ant-form-item-label"><label for="n" style="font-size:${label}px">姓名</label></div><div class="ant-form-item-control"><input id="n" class="ant-input" aria-label="姓名" style="font-size:${input}px;height:36px;box-sizing:border-box;border-radius:${width>640?11:8}px"></div></div></div></form>`;
    await page.setContent(html);
    const result = await measureBoundaries(page);
    expect.soft(result.violations).toEqual([]);
    expect.soft(result.coverage.formPair).toBe(1);
    await page.locator("label").evaluate(el => el.style.marginRight = "8px");
    expect.soft((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"field-distance"}));
    await page.locator("label").evaluate(el => el.hidden = true);
    expect.soft((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"field-label"}));
  }
});

test("插画卡按实际行宽分列，独立移动卡拦截微小金额", {tag:"@mock-ui"}, async ({page}) => {
  await page.setViewportSize({width:1024,height:900});
  await page.goto("/#/workbench");
  const overview = page.locator(".workbench-page:not(.h5-workbench) .ui-stat-row--overview > .ui-stat");
  await expect(overview).toHaveCount(4);
  for (const card of await overview.all()) {
    await expect(card).toHaveCSS("min-height","110px");
    await expect(card).toHaveCSS("padding","15px 20px");
  }
  await page.setViewportSize({width:1200,height:900});
  for (const [n,width,cols] of [[4,403,1],[4,404,2],[4,821,2],[4,822,4],[3,537,1],[3,538,3]]) {
    const item = '<div class="ui-stat" style="padding:15px 20px;min-height:110px;border-radius:16px"><svg width="20" height="20" class="desktop-metric-icon"></svg></div>';
    await page.setContent(`<div class="desktop-center"><div class="ui-stat-row" style="display:grid;width:${width}px;gap:14px;grid-template-columns:repeat(${cols},1fr)">${item.repeat(n)}</div></div>`);
    expect.soft((await measureBoundaries(page)).violations).toEqual([]);
    await page.locator(".ui-stat-row").evaluate((el,n) => el.style.gridTemplateColumns = "repeat("+(n-1)+",1fr)",n);
    expect.soft((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"stat-columns"}));
  }
  await page.setContent('<div class="desktop-ledger"><div class="ui-stat-row ledger-metrics"><div class="ui-stat" style="min-height:110px;border-radius:16px;padding:14px"></div></div></div>');
  expect((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"render-padding"}));
  await page.locator(".ui-stat").evaluate(el => el.style.padding = "15px 20px");
  expect((await measureBoundaries(page)).violations).toEqual([]);
  await page.setViewportSize({width:390,height:844});
  await page.setContent('<div class="ui-stat-row"><div class="ui-stat" style="min-height:78px;padding:8px;border-radius:12px"><svg data-kind="cost" width="30" height="30"></svg><div class="ui-stat__label">成本</div><div class="ui-stat__value" style="font-size:9px">2000</div></div></div>');
  expect((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"stat-value"}));
  await page.locator(".ui-stat-row").evaluate(row => {
    row.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px";
    row.innerHTML = row.innerHTML.repeat(3);
  });
  expect((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"stat-last"}));
});

test("非模态背景、含文字图标、嵌套省略、标题大纲与同色焦点均纳入验收", {tag:"@mock-ui"},async ({page})=>{
  await page.setContent('<main><h1>概况</h1><h3><span style="display:block;overflow:hidden;white-space:nowrap;width:20px">很长的标题无法显示</span></h3><li><svg aria-hidden="true" style="position:absolute" width="80" height="30"><text x="0" y="10">1</text></svg><span>本行金额</span></li><button style="pointer-events:none">无法点击</button><small style="font-size:11px">金额</small></main><div role="dialog" style="position:fixed;top:240px"><button>关闭</button></div>');
  expect.soft((await measureBoundaries(page)).violations.map((v:{rule:string})=>v.rule)).toEqual(expect.arrayContaining(["action-unreachable","image-text-overlap","text-clipped"]));
  const issues = accessibilityFailures(await page.evaluate(inspectContrast),await measureAccessibility(page));
  expect.soft(issues.map((v:{rule:string})=>v.rule)).toEqual(expect.arrayContaining(["heading-order","tiny-text"]));
  await page.setContent('<main><div role="heading" aria-level="2">内容</div></main>');
  expect.soft((await measureAccessibility(page)).headings).toContainEqual(expect.objectContaining({rule:"page-heading"}));
  await page.setContent('<style>body{background:white}button{outline:none}button:focus{outline:3px solid white}</style><button>确定</button>');
  await page.evaluate(captureFocusStyles);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(inspectFocus)).toMatchObject({focusRing:false});
});

test("渐变按字形像素判定，无法取证的样本保留原因与独立覆盖状态", {tag:"@mock-ui"}, async ({page}) => {
  await page.setContent(`<style>p{font:20px sans-serif;color:white;background:linear-gradient(90deg,#111 50%,white 50%)}</style>
    <p style="text-shadow:0 0 .25px currentColor">深底</p><p style="text-align:right">白底</p><p style="margin-top:200vh">屏外</p>`);
  const result = await measureContrast(page);
  expect(result.fails.map((f:{text:string}) => f.text)).toEqual(["白底"]);
  expect(result.review).toEqual([]);
  expect(result.pixels).toMatchObject({checked:3,failed:1,revealed:1});
  expect(await page.locator("p").first().evaluate(el=>getComputedStyle(el).webkitTextFillColor)).toBe("rgb(255, 255, 255)");
  const summary = ruleCoverage([{status:"违规",contrast:result,boundaries:await measureBoundaries(page),a11y:await measureAccessibility(page)}]);
  expect(summary.contrast).toMatchObject({failed:1,review:0,measured:1});
  expect(summary.formPair.unobserved).toBe(1);
});

// 仅向模拟站中选定的无写入控件发送按键。检查点击、状态变化或同组焦点移动。
async function keyboardResponse(target: Locator, key: string) {
  await target.focus();
  const handle = await target.elementHandle();
  const before = await handle.evaluate(el => {
    el.addEventListener("click",()=>el.setAttribute("data-key-click","1"),{once:true});
    return el.getAttribute("aria-pressed");
  });
  try {
    await target.press(key);
    return await handle.evaluate((el,{key,before}) => {
      if (!key.startsWith("Arrow")) return el.hasAttribute("data-key-click") || before !== el.getAttribute("aria-pressed");
      const group = el.closest('[role="toolbar"],[role="tablist"]');
      if (!group) return false;
      const selector = group.matches('[role="tablist"]') ? '[role="tab"]' : 'button,[role="button"]';
      const members = [...group.querySelectorAll(selector)].filter(item =>
        item.closest('[role="toolbar"],[role="tablist"]') === group &&
        !item.matches(':disabled,[aria-disabled="true"]') && item.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
      const index = members.indexOf(el);
      const delta = ["ArrowLeft","ArrowUp"].includes(key) ? -1 : 1;
      const next = members[(index + delta + members.length) % members.length];
      return index >= 0 && members.length > 1 && (document.activeElement === next ||
        (document.activeElement === group && !!next.id && group.getAttribute("aria-activedescendant") === next.id));
    },{key,before});
  } finally {
    await handle.evaluate(el=>el.removeAttribute("data-key-click"));
    await handle.dispose();
  }
}

test("模拟站按 Enter、空格和方向键验证激活与组内移动", {tag:"@mock-ui"},async ({page})=>{
  await page.setContent('<div role="button" tabindex="0" onclick="this.ariaPressed=true">查看</div><div role="toolbar"><button>查询</button><button tabindex="-1">导出</button></div>');
  const button = page.getByRole("button",{name:"查看"});
  const toolbar = page.getByRole("toolbar");
  for (const key of ["Enter","Space"]) expect.soft(await keyboardResponse(button,key)).toBe(false);
  expect.soft(await keyboardResponse(toolbar.locator("button").first(),"ArrowRight")).toBe(false);
  await button.evaluate(el => el.onkeydown = e => {if (["Enter"," "].includes(e.key)) el.click();});
  for (const key of ["Enter","Space"]) expect(await keyboardResponse(button,key)).toBe(true);
  for (const key of ["Enter","Space"]) {
    await page.goto("/#/operations");
    const card = page.getByRole("button",{name:/订单总数/}).first();
    await expect(card).toBeEnabled();
    await card.press(key);
    await expect(page).toHaveURL(/#\/business\/ledger\?.*from_overview=1/);
  }
  await page.goto("/#/business");
  const tabs = page.getByRole("tablist").first();
  const selected = tabs.getByRole("tab",{selected:true}).first();
  await expect(selected).toBeVisible();
  await page.evaluate(captureFocusStyles);
  expect(await keyboardResponse(selected,"ArrowRight")).toBe(true);
  expect(await keyboardResponse(tabs.locator('[role="tab"]:focus'),"ArrowLeft")).toBe(true);
  await page.waitForTimeout(320);
  expect(await page.evaluate(inspectFocus)).toMatchObject({focusRing:true});
});

test("双端减少动效和降低透明度在实际导航生效", {tag:"@mock-ui"}, async ({page})=>{
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia",{features:[
    {name:"prefers-reduced-motion",value:"reduce"},{name:"prefers-reduced-transparency",value:"reduce"},
  ]});
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto("/");
    const link = page.locator('.nav-item[data-nav-key="customers"]:visible');
    await link.click();
    await expect(link).toHaveAttribute("aria-current","page");
    const active = page.locator(".page-slot.page-enter");
    await expect(active.locator(".ui-stack:visible").first()).toBeVisible();
    const result = await active.evaluate(slot => {
      const css = getComputedStyle(document.documentElement);
      return {
        motion:matchMedia("(prefers-reduced-motion: reduce)").matches,
        blur:["--glass-blur","--glass-blur-md","--scrim-blur"].map(k=>css.getPropertyValue(k).trim()),
        mask:getComputedStyle(document.querySelector(".nav-list")!).maskImage,
        moves:slot.getAnimations().some(a =>
          Number(a.effect?.getTiming().duration)>1 && (a.effect as KeyframeEffect).getKeyframes().some(k=>k.transform || k.translate)),
      };
    });
    expect(result).toEqual({motion:true,blur:["none","none","none"],mask:"none",moves:false});
  }
});

test("多行外框不可漏检，显式关联的可见标签按实际位置测量", {tag:"@mock-ui"}, async ({page}) => {
  await page.setContent(`<div class="business-registration-form"><span class="ant-input-affix-wrapper">
    <textarea class="ant-input" style="height:12px;font-size:9px" placeholder="备注"></textarea></span></div>`);
  const bad = await measureBoundaries(page);
  expect.soft(bad.coverage.formControl).toBe(1);
  expect.soft(bad.violations.map((v:{rule:string})=>v.rule)).toEqual(expect.arrayContaining(["field-label","render-font","render-height"]));
  await page.setContent(`<div class="business-registration-form" style="display:flex;gap:8px;font-size:14px">
    <span id="label">说明</span><span class="ant-input-affix-wrapper">
    <textarea class="ant-input" style="font:14px sans-serif;height:60px" aria-labelledby="label"></textarea></span></div>`);
  const good = await measureBoundaries(page);
  expect(good.coverage).toMatchObject({formControl:1,formPair:1,formLabel:1});
  expect(good.inventory.component).toMatchObject({formControl:1,formPair:1,formLabel:1});
  expect(good.violations).toEqual([]);
});

test("透明阴影和同色混色轮廓不充当焦点反馈", {tag:"@mock-ui"}, async ({page})=>{
  for (const [css, expected] of [
    ["box-shadow:0 0 0 3px transparent",false],["outline:2px solid color(srgb 1 1 1)",false],
    ["box-shadow:0 0 0 2px navy",true],["outline:2px solid color(srgb 0 0 0)",true],
  ] as const) {
    await page.setContent('<style>body{background:white}button{outline:none}button:focus{'+css+'}</style><button>操作</button>');
    await page.evaluate(captureFocusStyles);
    await page.keyboard.press("Tab");
    expect((await page.evaluate(inspectFocus))?.focusRing,css).toBe(expected);
  }
});

test("复合控件的焦点入口不能替代无关按钮，页面必须具有主区域", {tag:"@mock-ui"}, async ({page})=>{
  await page.setContent(`<div role="toolbar"><button tabindex="0">可达</button><div role="button" class="lost">不可达</div></div>
    <div role="tablist"><button role="tab" tabindex="0">甲</button><button role="tab" tabindex="-1">乙</button></div>`);
  const info = await measureAccessibility(page, true);
  expect.soft(info.keyboardUnreachable).toEqual(["div.lost"]);
  expect(info.headings).toContainEqual(expect.objectContaining({rule:"page-main"}));
});

test("纯色伪元素与滚动容器内的复杂背景按字形检查并恢复滚动", {tag:"@mock-ui"}, async ({page})=>{
  await page.setContent(`<style>p{position:relative;isolation:isolate;color:white;background:black;font-size:20px}
    p::before{content:"";position:absolute;inset:0;background:white;z-index:-1}</style>
    <p>白底白字</p><div id="scroll" style="overflow:auto;height:120px"><div style="height:200vh"></div>
    <p>屏外白字</p><div style="color:white;background:linear-gradient(black,navy)">屏外合格</div></div>`);
  const result = await measureContrast(page);
  expect.soft(result.fails.map((v:{text:string})=>v.text)).toEqual(["白底白字","屏外白字"]);
  expect.soft(result.pixels.checked).toBe(3);
  expect(await page.locator("#scroll").evaluate(el=>el.scrollTop)).toBe(0);
  await page.setContent(`<style>body{height:100vh;overflow-x:hidden;margin:0}p{margin:0;color:white;background:linear-gradient(white,white)}</style>
    <div style="height:180vh"></div><p>根滚动</p><div style="overflow:clip;height:10px"><p style="margin-top:50px">永久裁切</p></div>`);
  const viewport = await measureContrast(page);
  expect(viewport.fails.map((v:{text:string})=>v.text)).toEqual(["根滚动"]);
  expect(viewport.review.map((v:{text:string})=>v.text)).toEqual(["永久裁切"]);
  expect(await page.evaluate(()=>scrollY)).toBe(0);
});

test("同类目标在全部视口消失仍按共享容器的独立语义阻断", {tag:"@mock-ui"}, async ({page})=>{
  await page.setContent(`<div class="ui-h5-list-query" style="display:flex;gap:8px"><input role="searchbox"/></div>`);
  await page.setViewportSize({width:390,height:844});
  const result = await measureBoundaries(page);
  const rows = [375,390].map(width=>({...result,width,key:"sample",family:"h5/sample"}));
  expect(summarizeCoverage(rows).missing).toEqual(expect.arrayContaining([
    "375/sample/search","390/sample/searchText","375/sample/toggle","390/sample/toggle"]));
});

test("库存描述登记在双端使用真实标签，多行输入与外框仅测量一次", {tag:"@mock-ui"}, async ({page}) => {
  test.slow();
  for (const width of [1440,390]) {
    await page.goto("about:blank");
    await page.setViewportSize({width,height:844});
    await page.goto("/#/business");
    if (width <= 640) await page.getByText(/验收库存/).first().click({timeout:10000});
    await page.getByRole("button",{name:width > 640 ? "运营" : "操作", exact:true}).first().click({timeout:10000});
    await page.getByText("描述",{exact:true}).filter({visible:true}).first().click();
    const field = page.getByLabel("账号描述",{exact:true});
    await expect(field).toBeVisible();
    await expect.poll(async () => {
      const result = await measureBoundaries(page);
      return {controls:result.coverage.formControl,pairs:result.coverage.formPair, errors:result.violations};
    },{timeout:4000}).toEqual({controls:2,pairs:2,errors:[]});
    const metrics = await field.evaluate((el: HTMLTextAreaElement) => {
      const label = el.labels![0], frame = el.closest(".ant-input-affix-wrapper")!;
      return { gap: Math.round(frame.getBoundingClientRect().left-label.getBoundingClientRect().right),
        label:Math.round(parseFloat(getComputedStyle(label).fontSize)), input:Math.round(parseFloat(getComputedStyle(el).fontSize)) };
    });
    expect(metrics).toEqual({gap:8,label:width > 640 ? 14 : 13,input:14});
  }
});

test("分段选择的透明输入在三种主题下均由可见选项显示焦点", {tag:"@mock-ui"}, async ({page})=>{
  for (const theme of ["light","dark","black"]) {
    await page.goto("/");
    await page.evaluate(value=>localStorage.setItem("heijin-theme-mode",value),theme);
    await page.goto("/#/business/ledger");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme",theme === "black" ? "dark" : theme);
    if (theme === "black") await expect(page.locator("html")).toHaveAttribute("data-dark-surface","black");
    const inputs = page.locator(".ant-segmented:visible input:checked");
    await inputs.first().waitFor({state:"attached"});
    await page.keyboard.press("Tab");
    for (const input of await inputs.all()) {
      await page.evaluate(captureFocusStyles);
      await input.focus();
      await page.waitForTimeout(320);
      expect(await page.evaluate(inspectFocus),theme).toMatchObject({visible:true,focusRing:true});
    }
  }
});

test("H5 顶栏五个时段的标题和品牌文字都能从山水背景辨认", {tag:"@mock-ui"}, async ({page}) => {
  test.slow();
  // 断网容器仍通过本机模拟 API 提供服务。固定在线默认态，断网告警会遮住被测顶栏。
  await page.addInitScript(() => {
    Object.defineProperty(navigator,"onLine",{configurable:true,value:true});
    localStorage.setItem("heijin-theme-mode","light");
  });
  for (const [period,hour] of [["predawn",3],["morning",8],["noon",12],["afternoon",16],["evening",20]] as const) {
    await page.clock.setFixedTime(new Date(2026,11,30,hour));
    for (const width of [320,390,640]) {
      // 在目标尺寸冷启动，避免采到上一个时段或视口过渡中的文字位置。
      await page.goto("about:blank");
      await page.setViewportSize({width,height:844});
      await page.goto("/#/customers");
      await expect(page.locator("html")).toHaveAttribute("data-h5-period",period);
      await expect(page.getByText("示例游戏",{exact:true}).first()).toBeVisible();
      const header = page.locator(".topbar[data-center-header]");
      await expect(header).toBeVisible();
      await header.evaluate(async el => {
        const src = getComputedStyle(el,"::after").backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
        if (!src) throw Error("顶栏背景未加载");
        const image = new Image();
        image.src = src;
        await image.decode();
        await Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished));
      });
      const contrast = await measureContrast(page,".topbar[data-center-header]");
      expect.soft(contrast.fails,period+" "+width).toEqual([]);
      expect.soft(contrast.pixels.checked,period+" "+width+" "+JSON.stringify(contrast.review)).toBeGreaterThanOrEqual(3);
    }
  }
});

test("原生字段、独立标签和同页第二个筛选容器逐实例检查", {tag:"@mock-ui"}, async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.setContent(`<form class="business-registration-form">
    <div class="form-field"><label for="a" class="form-field__label">账号</label>
    <input id="a" class="ant-input"><input class="ant-input" aria-label="昵称"></div>
    <select aria-label="来源"><option>示例</option></select></form>
    <div class="ui-h5-list-query"><button class="ui-filter-toggle">筛选</button></div>
    <div class="ui-h5-list-query"><button>筛选</button></div>`);
  const result = await measureBoundaries(page);
  expect.soft(result.coverage.formControl).toBe(3);
  expect.soft(result.inventory.component.formControl).toBe(3);
  expect.soft(new Set(result.instanceIds.formControl).size).toBe(3);
  expect.soft(result.violations.filter((v:{rule:string})=>v.rule==="field-label")).toHaveLength(2);
  expect(result.violations).toContainEqual(expect.objectContaining({rule:"missing-control",expected:"toggle"}));
});

test("交互角色共享边界与无障碍检查，近似背景不能充当键盘焦点", {tag:"@mock-ui"}, async ({page})=>{
  await page.setContent(`<style>button{outline:none;background:white}button:focus{background:#fefefe}
    div{position:fixed;left:-400px;width:100px;height:32px}</style><button>继续</button>
    <div role="slider" tabindex="0"></div><div role="menuitemcheckbox" tabindex="0">选项</div>`);
  await page.evaluate(captureFocusStyles);
  await page.keyboard.press("Tab");
  expect.soft((await page.evaluate(inspectFocus))?.focusRing).toBe(false);
  expect.soft((await measureAccessibility(page)).controls).toBe(3);
  expect((await measureBoundaries(page)).violations.filter((v:{rule:string})=>v.rule==="action-outside")).toHaveLength(2);
});

test("复杂底色按实际字形区分透明点击层、遮挡、SVG 和脱敏输入", {tag:"@mock-ui"}, async ({page})=>{
  await page.setContent(`<style>div,input,svg{display:block;position:relative;background:linear-gradient(white,white);color:white;font:18px sans-serif}
    input::placeholder{color:white}button{position:absolute;inset:0;border:0;background:transparent}</style>
    <div><span style="pointer-events:none">透明覆盖</span><button></button></div>
    <div><span>真实遮挡</span><button style="background:black"></button></div>
    <svg width="160" height="40"><text x="0" y="24" fill="white">图表</text></svg>
    <input value="机密示例"><input placeholder="搜索"/>`);
  const result = await measureContrast(page);
  expect.soft(JSON.stringify(result)).not.toContain("机密示例");
  expect.soft(result.fails.map((v:{text:string})=>v.text)).toEqual(["透明覆盖","图表","输入内容","占位文字"]);
  expect(result.review.map((v:{text:string})=>v.text)).toEqual(["真实遮挡"]);
});

test("双端有损确认保留编号和名称，取消后返回原界面", {tag:"@mock-ui"}, async ({page})=>{
  for (const width of [1440,390]) {
    const mobile = width === 390;
    await page.setViewportSize({width,height:844});
    await page.goto("/#/customers");
    const record = page.getByText("示例游戏",{exact:true}).first();
    await expect(record).toBeVisible();
    if (mobile) await record.click();
    await page.getByRole("button",{name:mobile ? "操作" : "更多客户操作",exact:true}).first().click();
    await page.getByText("拉黑",{exact:true}).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("CUS0011",{exact:true})).toBeVisible();
    await expect(dialog.getByText("示例游戏",{exact:true})).toBeVisible();
    await expect.poll(async ()=>(await measureBoundaries(page)).violations).toEqual([]);
    await dialog.getByRole("button",{name:"取消",exact:true}).click();
    await expect(dialog).toBeHidden();
    if (mobile) {
      const details = page.getByRole("region",{name:"客户详情"});
      await expect(details.getByText("示例游戏",{exact:true})).toBeVisible();
      await details.getByRole("button",{name:"返回客户列表"}).click();
    }
    await expect(record).toBeVisible();
  }
});

test("表单实测行距、裁切标签和多行首行位置", {tag:"@mock-ui"}, async ({page}) => {
  const css = '<style>label,input,textarea{font:14px/36px sans-serif;box-sizing:border-box;height:36px;border-radius:11px}.form-field{display:flex;gap:8px}.adaptive-form-grid{display:grid;row-gap:12px}</style>';
  const measure = async (row="",label="",grid="") => {
    await page.setContent(css + '<form class="business-registration-form"><div class="adaptive-form-grid" style="'+grid+'"><div class="form-field" style="'+row+'"><label for="a" style="'+label+'">备注</label><textarea id="a" style="height:72px"></textarea></div><div class="form-field"><label for="b">手机</label><input id="b"></div></div></form>');
    return (await measureBoundaries(page)).violations.map((v:{rule:string})=>v.rule);
  };
  expect.soft(await measure()).toEqual([]);
  expect.soft(await measure("","","grid-template-columns:1fr 1fr")).toEqual([]);
  expect.soft(await measure("margin-bottom:-14px")).toContain("render-gap");
  expect.soft(await measure("","clip-path:circle(0%)")).toContain("field-label");
  expect.soft(await measure("","clip-path:inset(0 99% 0 0)")).toContain("field-label");
  expect.soft(await measure("margin-bottom:20px")).toContain("render-gap");
  expect.soft(await measure("","transform:translateY(100px)")).toContain("field-distance");
  expect.soft(await measure("","clip-path:inset(100%)")).toContain("field-label");
});

test("输入内容、占位文字和生成文字只记录匿名测量", {tag:"@mock-ui"}, async ({page}) => {
  await page.setContent('<style>input::placeholder{font-size:8px}p{background:white;color:#eee}p:after{content:attr(data-label);font-size:9px}</style><input aria-label="说明" value="私密内容" style="font-size:8px"><input placeholder="私密提示" aria-label="地址"><p data-label="私密标签"></p>');
  const info = await measureAccessibility(page);
  const contrast = await measureContrast(page);
  expect.soft(info.tiny.map((v:{text:string})=>v.text)).toEqual(["输入内容","占位文字","生成文字"]);
  expect.soft(contrast.fails).toContainEqual(expect.objectContaining({text:"生成文字"}));
  expect(JSON.stringify([info,contrast])).not.toContain("私密");
});

test("方向键须到达同组可用成员", {tag:"@mock-ui"},async ({page})=>{
  await page.setContent('<div role="tablist"><div role="tab" tabindex="0">甲</div><button>关闭</button><div role="tab" tabindex="-1">乙</div></div>');
  const tab = page.getByRole("tab").first();
  expect.soft(await keyboardResponse(tab,"ArrowRight")).toBe(false);
  await tab.evaluate(el=>el.addEventListener("keydown",()=>document.querySelector("button")!.focus()));
  expect.soft(await keyboardResponse(tab,"ArrowRight")).toBe(false);
});

test("H5 档案和台账详情右侧品牌在五个时段均可读", {tag:"@mock-ui"}, async ({page})=>{
  test.slow();
  await page.addInitScript(()=>localStorage.setItem("heijin-theme-mode","light"));
  await page.setViewportSize({width:390,height:844});
  for (const hour of [3,8,12,16,20]) {
    await page.clock.setFixedTime(new Date(2026,11,30,hour));
    for (const [path,record] of [["customers","示例游戏"],["business","验收库存"]]) {
      await page.goto("about:blank");
      await page.goto("/#/"+path);
      await page.getByText(record).first().click();
      await expect(page.locator(".h5-customer-profile,.h5-order-detail.h5-detail-flow").first()).toBeVisible();
      const header = page.locator(".topbar.view-head");
      await header.evaluate(async el=>{
        const src = getComputedStyle(el,"::after").backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
        if (!src) throw Error("顶栏背景未加载");
        const image = new Image();
        image.src = src;
        await image.decode();
      });
      const contrast = await measureContrast(page,".topbar.view-head");
      expect.soft(contrast.fails,path+" "+hour).toEqual([]);
      expect.soft(contrast.pixels.checked,path+" "+hour).toBeGreaterThanOrEqual(2);
    }
  }
});

test("可编辑文本脱敏，缩放及读屏隐藏文字仍按可见尺寸检查",{tag:"@mock-ui"},async({page})=>{
  await page.setContent('<div contenteditable="true" aria-label="说明" style="font-size:9px;color:#eee">私密文本</div><div style="transform:scale(.5);font-size:14px">缩放</div><span aria-hidden="true" style="font-size:8px">提示</span>');
  const a=await measureAccessibility(page), c=await measureContrast(page);
  await page.keyboard.press("Tab");
  expect.soft(a.tiny).toHaveLength(3);
  expect(JSON.stringify([a,c,await page.evaluate(inspectFocus)])).not.toContain("私密");
});

test("启动加载图标和提示在手机横竖屏与电脑视口整体居中", { tag: "@mock-ui" }, async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/auth/me*", async route => {
    await pending;
    await route.fallback();
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const loading = page.locator(".page-loading--screen .page-loading__content");
    await expect(loading).toContainText("正在读取权限");
    await expect(loading.locator("svg")).toBeVisible();
    for (const [width, height] of [[390, 844], [844, 390], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      const box = (await loading.boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(1);
      expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(1);
    }
  } finally {
    release();
  }
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.locator(".page-loading--screen")).toHaveCount(0);
});

test("双端分润录入区共用配置并按登记表验收", { tag:"@mock-ui" }, async ({page}) => {
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto(`/?viewport=${width}#/business/ledger`);
    if (width <= standard.viewport.narrow) {
      await page.getByRole("button", {name:/HS0010/}).first().click();
      await page.getByRole("button", {name:"操作",exact:true}).click();
      await page.getByRole("menuitem",{name:"分润配置"}).click();
    } else {
      await page.getByRole("row").filter({hasText:"HS0010"}).getByRole("button",{name:"分润配置"}).click();
    }
    const form = page.locator('[data-form-scope="ALLOCATION"]');
    await expect(form.locator(".allocation-people input:visible").first()).toBeVisible();
    await expect.poll(async () => {
      const result=await measureBoundaries(page);
      if (!result.coverage.formControl || !result.coverage.formLabel) return ["缺少分润控件或标签"];
      return result.violations;
    }).toEqual([]);
  }
});

test("普通导航恢复双端列表页签和搜索，显式链接优先", { tag:"@mock-ui" }, async ({page})=>{
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto("/#/business/ledger");
    const search = page.getByLabel("搜索订单",{exact:true}).filter({visible:true}).first();
    await search.fill("HS0001");
    await expect(page).toHaveURL(/search=HS0001/);
    await page.locator('[data-nav-key="customers"]').click();
    await expect(page.getByText("示例游戏").first()).toBeVisible();
    await page.locator('[data-nav-key="business"]').click();
    await expect(page).toHaveURL(/business\/ledger\?search=HS0001/);
    await expect(search).toHaveValue("HS0001");
    await page.goto("/#/business/inventory");
    await expect(page.getByRole("tab",{selected:true}).first()).toContainText("库存");
  }
});

// 只在模拟写入接口上验证。实际入口、字段和响应由场景提供，行为断言与业务名称无关。
async function verifyWriteCycle(dialog: Locator, submit: Locator, field: Locator, requests: ()=>number,
  release: ()=>void, error: string, returnFocus?: Locator) {
  const draft = await field.inputValue();
  try {
    await submit.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
    await expect.poll(requests).toBe(1);
    await expect(submit).toHaveClass(/loading/);
    await field.press("Enter");
    expect(requests()).toBe(1);
  } finally { release(); }
  await expect(dialog.getByText(error,{exact:false}).first()).toBeVisible();
  await expect(field).toHaveValue(draft);
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(requests()).toBe(2);
  if (returnFocus) await expect(returnFocus).toBeFocused();
}

test("双端写入等待时防重，失败保留输入和可见反馈，重试后关闭", {tag:"@mock-ui"},async ({page})=>{
  test.slow();
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto("about:blank");
    let calls=0;
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    await page.unroute(/\/api\/customers$/);
    await page.route(/\/api\/customers$/,async route=>{
      if (route.request().method()!=="POST") return route.fallback();
      const attempt=++calls;
      await pending;
      if (attempt===1) return route.fulfill({status:409,json:{code:"CONFLICT",message:"验收写入冲突"}});
      return route.fulfill({json:{duplicate_candidates:[]}});
    });
    await page.goto("/#/customers");
    const trigger=page.getByRole("button",{name:width===390?"新建":"新建客户",exact:true});
    await trigger.focus();
    await trigger.click();
    const dialog=page.getByRole("dialog");
    const name=dialog.locator("#display_name");
    await name.fill("验收客户");
    const submit=dialog.getByRole("button",{name:"建档"});
    await verifyWriteCycle(dialog,submit,name,()=>calls,release,"验收写入冲突",width>640 ? trigger : undefined);
  }
});

test("长文本、空列表和极端金额连续跨端缩放不越界", {tag:"@mock-ui"},async ({page})=>{
  test.slow();
  const customer=(uiResponse("customers",new URLSearchParams()) as {items:object[]}).items[0];
  const text="客户ABC".repeat(24);
  let empty=false;
  await page.route(/\/api\/customers\?/,route=>route.fulfill({json:{items:empty?[]:[{...customer,display_name:text}],total:empty?0:1,limit:20,offset:0}}));
  const overview=uiResponse("finance/overview",new URLSearchParams());
  await page.route("**/api/finance/overview**",route=>route.fulfill({json:JSON.parse(JSON.stringify(overview).replaceAll("2025.00","-987654321098.76"))}));
  for (const state of ["long","empty","amount"]) {
    empty=state==="empty";
    await page.goto("about:blank");
    await page.goto(state==="amount"?"/#/funds":"/#/customers");
    for (const width of [1440,641,640,390,320,641,1440]) {
      await page.setViewportSize({width,height:844});
      const main=page.locator("#main-content");
      if(state==="long") await expect(main).toContainText(text);
      if(state==="empty") await expect(main).toContainText(/暂无|没有|无数据|无匹配/);
      if(state==="amount") await expect(main).toContainText(/987,?654,?321,?098/);
      const result=await measureBoundaries(page);
      expect.soft(result.violations,state+" "+width).toEqual([]);
      expect(result.counts.actions).toBeGreaterThan(0);
    }
  }
});

test("对比度截图期间底图变化必须保留复核证据", {tag:"@mock-ui"},async ({page})=>{
  await page.setContent('<p style="color:white;background:linear-gradient(black,black)">背景变化</p>');
  const screenshot=page.screenshot.bind(page);
  let frame=0;
  page.screenshot=async options=>{
    const image=await screenshot(options);
    if (++frame===1) await page.locator("p").evaluate(el=>{el.style.background="linear-gradient(white,white)";});
    return image;
  };
  const result=await measureContrast(page);
  expect(result.review[0]?.reason).toContain("背景变化");
  expect(result.pixels.checked).toBe(0);
  expect(result.fails).toEqual([]);
});

test("跨中心切换恢复双端列表滚动位置", {tag:"@mock-ui"},async ({page})=>{
  const customer=(uiResponse("customers",new URLSearchParams()) as {items:object[]}).items[0];
  const items=Array.from({length:20},(_,i)=>({...customer,id:i+1,customer_no:"CUS"+(1000+i),display_name:"滚动样本"+i}));
  await page.route(/\/api\/customers\?/,route=>route.fulfill({json:{items,total:20,limit:20,offset:0}}));
  for(const width of [390,1440]) {
    await page.goto("about:blank");
    await page.setViewportSize({width,height:620});
    await page.goto("/#/customers");
    const row=page.getByText("滚动样本0",{exact:true}).first();
    await expect(row).toBeVisible();
    const offset=()=>page.evaluate(()=>document.body.scrollTop || document.documentElement.scrollTop);
    await waitForStableLayout(page);
    await page.evaluate(()=>{document.body.scrollTop=100;document.documentElement.scrollTop=100;});
    await expect.poll(offset).toBe(100);
    const before=await offset();
    await page.locator('[data-nav-key="business"]').click();
    await expect(page.getByRole("tab",{selected:true}).first()).toBeVisible();
    await expect.poll(offset).toBe(0);
    await page.locator('[data-nav-key="customers"]').click();
    await expect(row).toBeVisible();
    await waitForStableLayout(page);
    await expect.poll(offset).toBe(before);
  }
});

test("三主题双端键盘正反向遍历覆盖列表、筛选、表单和抽屉", {tag:"@mock-ui"}, async ({context},info)=>{
  test.setTimeout(360000);
  for(const theme of ["light","dark","black"]) {
    const page=await context.newPage();
    await page.addInitScript(t=>localStorage.setItem("heijin-theme-mode",t),theme);
    const samples=await verifyFocus(page,theme);
    await page.close();
    await info.attach("focus-"+theme,{body:JSON.stringify(samples),contentType:"application/json"});
  }
});

test("三主题跨端导航按权限核对入口、顺序、点击路由及唯一选中项", {tag:"@mock-ui"},async ({context})=>{
  test.setTimeout(300000);
  for(const theme of ["light","dark","black"]) {
    const page=await context.newPage();
    await page.addInitScript(t=>localStorage.setItem("heijin-theme-mode",t),theme);
    await verifyNavigation(page,theme);
    await page.close();
  }
});

test("双端权限、客户和资金读取遇到服务错误及断网时限制补读并允许手动恢复", {tag:"@mock-ui"}, async ({context})=>{
  test.setTimeout(360000);
  for(const width of [390,1440]) for(const key of ["auth/me","customers","finance/overview"]) {
    for(const status of [500,503,"offline"] as const) await test.step(width+" "+key+" "+status,async ()=>{
      const page=await context.newPage();
      try { await verifyRecovery(page,width,key,status); }
      finally { await page.close(); }
    });
  }
});

test("按导航和页签自动发现桌面界面并逐项核对实际边界", {tag:"@mock-ui"}, async ({page},info)=>{
  test.setTimeout(360000);
  await auditSections(page,info,1440);
});

test("按导航和页签自动发现手机界面并逐项核对实际边界", {tag:"@mock-ui"}, async ({page},info)=>{
  test.setTimeout(360000);
  await auditSections(page,info,390);
});

test("模拟软键盘多次升降后输入框可见且关闭恢复视口", {tag:["@mock-ui","@portable"]}, async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto("/#/customers");
  await page.getByRole("button",{name:"新建",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const fields=dialog.locator('input:visible:not([readonly]):not([disabled]):not([role=combobox]),textarea:visible');
  await expect(fields.last()).toBeVisible();
  await waitForStableLayout(page);
  for (const height of [420,330,490,844]) {
    const field=fields.last();
    await field.focus();
    await expect(field).toBeFocused();
    await page.evaluate(h=>{
      const v=window.visualViewport!;
      Object.defineProperty(v,"height",{configurable:true,value:h});
      Object.defineProperty(v,"offsetTop",{configurable:true,value:h===330?40:0});
      v.dispatchEvent(new Event("resize"));
    },height);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue("--h5-modal-height")))
      .toBe(height===844?"":height+"px");
    await waitForStableLayout(page);
    await expect.poll(()=>field.evaluate(n=>{
      const r=n.getBoundingClientRect(),v=window.visualViewport!;
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (n===document.activeElement && r.top>=v.offsetTop && r.bottom<=v.offsetTop+v.height && n.contains(hit)) return null;
      return {top:r.top,bottom:r.bottom,offset:v.offsetTop,height:v.height,hit:hit?.localName};
    })).toBeNull();
  }
  await expect(dialog.getByRole("button",{name:"建档"})).toBeEnabled();
});

test("等效缩放四档核对密集长文本列表和弹窗边界", {tag:["@mock-ui","@portable"]}, async ({browser,baseURL},info)=>{
  test.slow();
  const customer=(uiResponse("customers",new URLSearchParams()) as {items:object[]}).items[0];
  const items=Array.from({length:20},(_,i)=>({...customer,id:i+1,customer_no:"KH"+(1000+i),display_name:"密集"+i+"长文本ABC".repeat(18)}));
  for(const scale of [0.8,1.25,1.5,2]) {
    const context=await browser.newContext({baseURL,serviceWorkers:"block",deviceScaleFactor:scale,
      viewport:{width:Math.round(1280/scale),height:Math.round(900/scale)}});
    try {
      await installUiMock({context},info);
      const page=await context.newPage();
      await page.route(/\/api\/customers\?/,r=>r.fulfill({json:{items,total:20,limit:20,offset:0}}));
      await page.goto("/#/customers");
      await expect(page.getByText(items[9].display_name,{exact:true}).first()).toBeAttached();
      for(const modal of [false,true]) {
        if(modal) {
          await page.getByRole("button",{name:/^新建(客户)?$/}).first().click();
          await expect(page.getByRole("dialog")).toBeVisible();
        }
        await waitForStableLayout(page);
        const result=await measureBoundaries(page);
        expect.soft(result.violations,scale+" "+modal).toEqual([]);
        expect(result.counts.actions).toBeGreaterThan(0);
      }
    } finally { await context.close(); }
  }
});

test("详情抽屉、原行编辑与新建表单双向遍历完整焦点环并返回列表", {tag:"@mock-ui"},async ({page})=>{
  test.setTimeout(180000);
  await page.goto("/#/customers");
  const trigger=page.getByRole("button",{name:"详情",exact:true}).first();
  await trigger.focus();
  await trigger.press("Enter");
  await auditDialogCycle(page);
  await page.getByRole("dialog").getByRole("button",{name:"编辑",exact:true}).click();
  const editor=page.getByRole("dialog").filter({hasText:"编辑客户"});
  await expect(editor).toBeVisible();
  await expect(editor.locator("#display_name")).toHaveValue("示例游戏");
  await auditDialogCycle(page);
  expect((await measureBoundaries(page)).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(trigger).toBeFocused();
  const create=page.getByRole("button",{name:"新建客户",exact:true});
  await create.press("Enter");
  await auditDialogCycle(page);
  await page.keyboard.press("Escape");
  await expect(create).toBeFocused();
});

test("双端慢查询晚于新结果返回时保持最新列表", {tag:["@mock-ui","@portable"]},async ({page})=>{
  test.slow();
  const customer=(uiResponse("customers",new URLSearchParams()) as {items:object[]}).items[0];
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto("about:blank");
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    const pattern=/\/api\/customers\?/;
    await page.route(pattern,async route=>{
      const old=decodeURIComponent(route.request().url()).includes("旧条件");
      if(old) await pending;
      return route.fulfill({json:{items:[{...customer,display_name:old?"过期结果":decodeURIComponent(route.request().url()).includes("新条件")?"当前结果":"初始结果"}],total:1,limit:20,offset:0}});
    });
    await page.goto("/#/customers");
    const input=page.locator('input[aria-label="搜索客户"]').first();
    const submit=async (value:string)=>{await input.fill(value);await input.press("Enter");};
    await expect(input).toBeVisible();
    const old=page.waitForRequest(r=>pattern.test(r.url()) && decodeURIComponent(r.url()).includes("旧条件"),{timeout:8000});
    try {
      await submit("旧条件");
      await old;
      const next=page.waitForResponse(r=>pattern.test(r.url()) && decodeURIComponent(r.url()).includes("新条件"),{timeout:8000});
      await submit("新条件");
      await next;
    } finally { release(); }
    await page.unrouteAll({behavior:"wait"});
    await waitForStableLayout(page);
    await expect(page.getByText("当前结果",{exact:true}).first()).toBeVisible();
    await expect(page.getByText("过期结果",{exact:true})).toHaveCount(0);
  }
});

test("手机配置编辑弹窗的单行与多行字段按实际外框逐项验收", {tag:"@mock-ui"},async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto("/#/settings/config-center/master/order-types");
  await page.getByRole("button",{name:"编辑",exact:true}).first().click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.locator("textarea").first()).toBeVisible();
  await waitForStableLayout(page);
  const result=await measureBoundaries(page);
  expect(result.coverage.formPair).toBeGreaterThanOrEqual(2);
  expect(result.violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("客户名称、编号、详情操作与资金标题和趋势日期使用双端文字层级", {tag:"@mock-ui"}, async ({page}) => {
  const typography = async (selector: string, size: number, weight: number) => {
    const element = page.locator(selector).first();
    await expect(element).toBeVisible();
    await expect.poll(() => element.evaluate(node => {
      const style = getComputedStyle(node);
      return [Math.round(parseFloat(style.fontSize)), Number(style.fontWeight)];
    }), {message:selector}).toEqual([size,weight]);
  };
  await page.route("**/api/finance/overview*", async route => {
    const data = uiResponse("finance/overview", new URLSearchParams()) as {period:object};
    await route.fulfill({json:{...data,period:{...data.period,inflow:"1.00",
      daily:[{day:"2026-12-23",inflow:"1.00",outflow:"0.00"}]}}});
  });
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto("/#/customers");
    if (width === 1440) {
      await typography(".profile-identity strong",14,600);
      await typography(".profile-number",13,500);
      await typography(".profile-detail",14,500);
    } else {
      await typography(".h5-party-row .h5-card-button__heading strong",13,600);
    }
    await page.goto("/#/funds");
    await typography(".daily-funds-bars small",12,400);
    if (width === 390) {
      await typography(".h5-funds-pie__title .ui-help-label",15,600);
      await page.getByRole("tab",{name:"押金",exact:true}).press("Enter");
      await typography(".h5-deposit-list .h5-finance-heading h2",15,600);
      await page.getByRole("tab",{name:"资金明细",exact:true}).press("Enter");
      const values = page.locator(".finance-cashflow .ui-stat__value:visible");
      await expect(values).toHaveCount(2);
      for (const value of await values.all()) {
        const size = await value.evaluate(el => Math.round(parseFloat(getComputedStyle(el).fontSize)));
        expect(size).toBeGreaterThanOrEqual(15);
        expect(size).toBeLessThanOrEqual(20);
      }
    }
  }
});

test("手机工作台三种建单入口的提交按钮遵循登记表尺寸", {tag:"@mock-ui"}, async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/#/workbench");
  for (const name of ["自营·回收","提号","代挂"]) {
    await page.locator(".ui-entry-card__title").filter({hasText:name}).click();
    const submit = page.locator('.order-create-modal .ant-modal-footer button[type="submit"]:visible');
    await expect(submit).toBeVisible();
    await expect.poll(async () => {
      const sample = await measureBoundaries(page);
      return sample.coverage.formSubmit ? sample.violations : ["未测到创建订单按钮"];
    }).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(submit).toBeHidden();
  }
});

test("详情字段和表格按同一字段及列头识别标签，滚动可达标题仍须完整", {tag:"@mock-ui"}, async ({page}) => {
  await page.setViewportSize({width:1440,height:844});
  await page.setContent(`<style>
    input { height:36px; font-size:14px; border-radius:11px; box-sizing:border-box }
    dt { font-size:14px } dd { margin:0 } th { font-size:13px }
    dl { display:flex;align-items:center;gap:8px }
  </style><form class="business-registration-form">
    <dl><dt>编号</dt><dd><input></dd></dl>
    <table><thead><tr><th scope="col">金额</th></tr></thead>
    <tbody><tr><td><input></td></tr><tr><td><input></td></tr></tbody></table>
    <div style="overflow:hidden;height:100px"><div id="scroll" style="overflow:auto;height:100px">
      <div style="height:180px"></div><h3>可滚动标题</h3></div></div>
  </form>`);
  const result = await measureBoundaries(page);
  expect(result.coverage.formPair).toBe(3);
  expect(result.violations).toEqual([]);
  expect(await page.locator("#scroll").evaluate(node => node.scrollTop)).toBe(0);
  await page.locator("dt,th").evaluateAll(nodes => nodes.forEach(node => node.style.visibility="hidden"));
  await page.locator("#scroll").evaluate(node => node.style.overflow="hidden");
  const rules = (await measureBoundaries(page)).violations.map((v:{rule:string}) => v.rule);
  expect(rules.filter((r:string) => r === "field-label")).toHaveLength(3);
  expect(rules).toContain("text-clipped");
});

test("新版本提示在桌面和手机继承弹窗标题字号并保留键盘焦点", {tag:"@mock-ui"}, async ({page}) => {
  const version = "77.99.1";
  await page.route("**/api/health*", route => route.fulfill({json:{app_version:version}}));
  await page.route("**/release-info/" + version + ".json", route => route.fulfill({
    json:{version,published_at:"2026-12-26T00:00:00Z"},
  }));
  await page.route("**/version-update.json*", route => route.fulfill({
    json:{version:"V" + version,highlights:["【双端共用】调整列表中较长名称和金额的展示。"]},
  }));
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto("/#/workbench");
    const title = page.locator(".release-prompt__heading");
    await expect(title).toHaveText("发现新版本");
    await expect.poll(() => title.evaluate(el => Math.round(parseFloat(getComputedStyle(el).fontSize))))
      .toBe(width === 390 ? 15 : 18);
    await expect.poll(() => title.evaluate(el => el.closest('[role="dialog"]')?.contains(document.activeElement))).toBe(true);
    await page.goto("about:blank");
  }
});

test("重置密码与编辑团队的标签、控件外框和字号符合双端规范", {tag:"@mock-ui"}, async ({page}) => {
  await page.route("**/api/teams", route => route.fulfill({json:[
    {id:1,name:"示例团队",team_type:"SELF",is_active:true,member_count:1},
  ]}));
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    for (const [section,tab,action] of [["users","人员","重置密码"],["teams","团队","编辑"]]) {
      if (width === 390) {
        await page.goto("/#/settings/organization/" + section);
        await page.locator(".h5-record__toggle:visible").first().click();
      } else {
        await page.goto("/#/settings");
        await page.getByRole("tab",{name:"人员与团队"}).press("Enter");
        await page.getByRole("tab",{name:tab,exact:true}).press("Enter");
      }
      await page.getByRole("button",{name:action,exact:true}).first().click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator("input").first()).toBeVisible();
      const result = await measureBoundaries(page);
      expect(result.coverage.formPair).toBeGreaterThan(0);
      expect(result.violations).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  }
});

test("固定弹窗标签不受背景滚动裁切，定位容器内的真实裁切仍阻断", {tag:"@mock-ui"}, async ({page}) => {
  await page.setContent(`<style>
    body { margin:0; height:100vh; overflow:hidden }
    main { height:200vh }
    form { position:fixed; top:180px; display:flex; gap:8px }
    label,input { font:14px/36px sans-serif; box-sizing:border-box; height:36px; border-radius:11px }
  </style><main><section style="overflow:hidden;height:60px">
    <form class="business-registration-form"><label for="field">核销说明</label><input id="field"></form>
  </section></main>`);
  await page.evaluate(() => window.scrollTo(0,innerHeight - 80));
  expect(await page.evaluate(() => document.body.getBoundingClientRect().bottom)).toBeLessThan(180);
  expect((await measureBoundaries(page)).coverage.formPair).toBe(1);
  await page.evaluate(() => {
    window.scrollTo(0,0);
    document.querySelector("section")!.style.transform = "translateZ(0)";
  });
  expect((await measureBoundaries(page)).violations).toContainEqual(expect.objectContaining({rule:"field-label"}));
});

test("关闭库存取消弹窗后清除隐藏表单的字段标识", {tag:"@mock-ui"}, async ({page}) => {
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto("/#/business/inventory");
    if (width === 390) {
      await page.locator(".h5-card-trigger").nth(1).click();
      await page.locator(".h5-actions-trigger").first().click();
      await page.getByRole("menuitem",{name:"取消",exact:true}).click();
    } else {
      await page.getByRole("button",{name:"取消",exact:true}).first().click();
    }
    const reason = page.locator(".inventory-void-modal textarea#reason");
    await expect(reason).toBeVisible();
    await page.getByRole("dialog").getByRole("button",{name:"返回",exact:true}).click();
    await expect(reason).toHaveCount(0);
    await page.goto("about:blank");
  }
});

test("表单字段从编辑切到新增时标签只关联当前输入框", {tag:"@mock-ui"}, async ({page}) => {
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    if (width === 390) {
      await page.goto("/#/settings/config-center/field/form-fields");
    } else {
      await page.goto("/#/settings");
      await page.getByRole("tab",{name:"配置中心",exact:true}).press("Enter");
      await page.getByRole("button",{name:"表单字段",exact:true}).click();
    }
    const panel = page.locator(".order-form-fields-panel");
    await panel.getByRole("button",{name:/^编辑/}).first().click();
    await panel.getByRole("button",{name:"取消编辑",exact:true}).first().click();
    await panel.getByRole("button",{name:"新增自定义字段",exact:true}).click();
    await expect(page.locator("#order-form-field-editor")).toHaveCount(1);
    const input = page.locator("#field_key");
    await expect(input).toHaveCount(1);
    await page.locator('label[for="field_key"]').click();
    await expect(input).toBeFocused();
  }
});

test("更正校准余额按弹窗实际宽度排列表单并对齐标签", {tag:"@mock-ui"}, async ({page}) => {
  await page.route("**/api/attachments/proofs*",route => route.fulfill({json:{items:[]}}));
  await page.route("**/api/reconciliations/page*",route => route.fulfill({json:{
    items:[{id:71,pool_id:1,account_label:"示例账户",reconciled_on:"2026-12-02",status:"RESOLVED",
      adjust_balance:true,system_balance:"1000.00",statement_balance:"980.00",difference:"-20.00",
      reason:"首次实盘",corrections:[],operation_operators:[],created_at:"2026-12-02T12:10:00"}],
    total:1,limit:10,offset:0,open_difference:"0.00",totals:{open:0,matched:0,resolved:0,calibrated:1},aging:[],
  }}));
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto("/#/funds?tab=reconciliations");
    if (width === 390) await page.locator(".reconciliation-panel .h5-record__toggle:visible").first().click();
    await page.getByRole("button",{name:"更正余额",exact:true}).click();
    await expect(page.getByRole("dialog").locator("textarea")).toBeVisible();
    const result = await measureBoundaries(page);
    expect(result.coverage.formPair).toBeGreaterThanOrEqual(2);
    expect(result.violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  }
});

test("吸底操作栏按自然间距验收并保留实际命中位置", {tag:"@mock-ui"}, async ({page}) => {
  await page.setContent(`<main style="height:200px;overflow:auto">
    <div class="ui-stack" style="display:flex;flex-direction:column;gap:16px">
      <section style="height:400px">预检内容</section>
      <footer style="position:sticky;bottom:0"><button>确认</button></footer>
    </div></main>`);
  const button = page.getByRole("button",{name:"确认"});
  const rect = await button.boundingBox();
  const spacing = async () => (await measureBoundaries(page)).violations
    .filter((v:{rule:string}) => v.rule.startsWith("stack-"));
  expect(await spacing()).toEqual([]);
  expect(await button.boundingBox()).toEqual(rect);
  await button.click({trial:true});
  await page.locator("footer").evaluate(el => el.style.marginTop = "12px");
  expect(await spacing()).toContainEqual(expect.objectContaining({rule:"stack-spacing"}));
});

test("资金明细支付凭证和订单业务凭证在双端可取消、替换和确认删除", {tag:"@mock-ui"}, async ({page}) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGhgAAAAASUVORK5CYII=", "base64");
  for (const width of [1366,390]) {
    await page.setViewportSize({width,height:844});
    for (const label of ["支付凭证","业务凭证"]) {
      let files = [{id:701,file_name:label+"-1.png"}];
      let editable = true;
      const writes: string[] = [];
      await page.route("**/api/**",async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.slice(5);
        if (path === "cashflows") return route.fulfill({json:{total:1,total_in:"0",total_out:"12",count_in:0,count_out:1,
          items:[{id:11,flow_no:"ZC00011",order_no:"HS0009",order_id:11,pool_id:1,ledger_type:"BUSINESS",direction:"OUT",
            category:"BUY",source_type:"ORDER_EVENT",amount:"12",occurred_on:"2026-12-01",proof_files:files,has_proof:!!files.length,can_edit_proof:editable}]}});
        if (path === "finance/overview/occupied-orders") return route.fulfill({json:{items:[{order_id:11,order_no:"HS0009",amount:"12"}],total_amount:"12"}});
        if (path === "attachments") return route.fulfill({json:{items:files,total:files.length}});
        if (path === "orders/11/cashflow-details") {
          const detail = uiResponse(path, new URLSearchParams()) as { items: { flow_no: string }[] };
          return route.fulfill({ json: { ...detail, items: detail.items.map(row => ({ ...row, can_edit_proof: row.flow_no === "SR00007" && editable })) } });
        }
        if (path === "attachments/proofs") {
          const items = label === "支付凭证" ? files.map(file => ({ ...file, entity_id: "SR00007" })) : [];
          return route.fulfill({ json: { items, total: items.length } });
        }
        if (path.endsWith("/download")) return route.fulfill({contentType:"image/png",body:png});
        if (path.endsWith("/thumbnail")) return route.fulfill({contentType:"image/png",body:png});
        if (/^attachments\/70[12]\/proof$/.test(path)) {
          if (request.method()==="GET") return route.fulfill({json:{...files[0],can_edit:editable}});
          expect(request.postDataJSON().content_base64).toContain("data:image/png;base64,");
          writes.push("replace"); files=[{id:702,file_name:label+"-1.png"}];
          return route.fulfill({json:files[0]});
        }
        if (path==="attachments/702" && request.method()==="DELETE") {
          writes.push("delete"); files=[]; return route.fulfill({json:{}});
        }
        return route.fallback();
      });
      const open = async () => {
        await page.goto("/#/funds?tab="+(label==="支付凭证"?"cashflows":"overview"));
        if (label==="业务凭证") {
          const occupation = width===390 ? page.locator(".h5-funds-capital .ui-stat--interactive").filter({hasText:"在途成本"})
            : page.getByRole("button",{name:"查看在途成本明细"});
          await occupation.click();
          await page.locator(".funds-order-link:visible").first().click();
          await page.getByRole("button",{name:"查看业务凭证"}).first().click();
        }
      };
      await open();
      const preview = page.getByRole("button", { name: label === "支付凭证" ? "放大查看凭证1" : "预览业务凭证-1.png" }).first();
      await expect(preview).toBeVisible();
      const bounds = await preview.boundingBox();
      expect([bounds?.width, bounds?.height]).toEqual([98, 98]);
      const edit = page.getByRole("button", { name: "替换" + label, exact: true });
      const remove = page.getByRole("button", { name: "删除" + label, exact: true });
      await expect(edit).toHaveCount(0);
      await expect(remove).toHaveCount(0);
      await preview.click();
      const enlarged = page.locator(".ant-image-preview-img:visible");
      await expect(enlarged).toBeVisible();
      await enlarged.click();
      if (width === 390) {
        await page.goto("/#/business/ledger/11");
        await page.locator(".orders-ledger-h5-detail").getByRole("button", { name: "操作" }).first().click();
      } else {
        await page.goto("/#/business");
        await page.getByRole("tab", { name: "订单台账" }).click();
        await page.getByRole("row").filter({ has: page.getByRole("cell", { name: "HS0009", exact: true }) })
          .getByRole("button", { name: "更多" }).click();
      }
      await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
      if (label === "业务凭证") await page.getByRole("button", { name: "查看业务凭证" }).first().click();
      const dialog = page.getByRole("dialog").filter({ has: page.getByText(label + "-1.png", { exact: true }) });
      await remove.click();
      await dialog.getByRole("button",{name:"取消"}).click();
      expect(writes).toEqual([]);
      const nextFile = { name: "替换.png", mimeType: "image/png", buffer: png };
      const chooser = page.waitForEvent("filechooser");
      await edit.first().click();
      await (await chooser).setFiles(nextFile);
      await dialog.getByRole("button",{name:"保存替换"}).click();
      await expect(dialog).toBeHidden();
      expect(writes).toEqual(["replace"]);
      await remove.click();
      await dialog.getByRole("button",{name:"确认删除凭证"}).click();
      await expect(edit).toHaveCount(0);
      expect(writes).toEqual(["replace","delete"]);
      if (label==="支付凭证") {
        editable=false;files=[{id:701,file_name:label+"-1.png"}];
        await open();
        await expect(page.getByRole("button",{name:"放大查看凭证1"})).toBeVisible();
        await expect(edit).toHaveCount(0);
      }
      await page.goto("about:blank");
      await page.unroute("**/api/**");
    }
  }
});

test("订单编辑资金明细可补第一张和追加支付凭证", { tag: "@mock-ui" }, async ({ page }) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGhgAAAAASUVORK5CYII=", "base64");
  for (const width of [1366, 390]) {
    const files: { id: number; file_name: string; entity_id: string }[] = [];
    await page.setViewportSize({ width, height: 844 });
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname.slice(5);
      if (path === "orders/11/cashflow-details") {
        const detail = uiResponse(path, new URLSearchParams()) as { items: { flow_no: string }[] };
        return route.fulfill({ json: { ...detail, items: detail.items.map((row: { flow_no: string }) =>
          ({ ...row, can_edit_proof: row.flow_no === "SR00007" })) } });
      }
      if (path === "attachments/cashflow/SR00007/proof") {
        expect(route.request().postDataJSON().content_base64).toContain("data:image/png;base64,");
        files.push({ id: 900 + files.length, file_name: "支付凭证-" + (files.length + 1) + ".png", entity_id: "SR00007" });
        return route.fulfill({ status: 201, json: files[files.length - 1] });
      }
      if (path === "attachments/proofs") return route.fulfill({ json: { items: files, total: files.length } });
      if (path.endsWith("/thumbnail")) return route.fulfill({ contentType: "image/png", body: png });
      return route.fallback();
    });
    await page.goto("/#/business");
    await page.getByRole("tab", { name: "订单台账" }).click();
    if (width === 390) {
      await page.goto("/#/business/ledger/11");
      await page.locator(".orders-ledger-h5-detail").getByRole("button", { name: "操作" }).first().click();
    } else {
      await page.getByRole("row").filter({ has: page.getByRole("cell", { name: "HS0009", exact: true }) })
        .getByRole("button", { name: "更多" }).click();
    }
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    for (const label of ["二次图片", "钱包实名图片"]) {
      const input = page.getByLabel("上传" + label, { exact: true });
      const gallery = page.locator(".order-detail__image-gallery").filter({ has: input });
      await input.setInputFiles({ name: "附件.png", mimeType: "image/png", buffer: png });
      const tile = gallery.locator(".account-proof-tile").last();
      const upload = gallery.locator(".order-detail__evidence-add");
      await expect(tile).toBeVisible();
      const a = await upload.boundingBox(), b = await tile.boundingBox();
      expect([a!.width, a!.height, b!.width, b!.height]).toEqual([98, 98, 98, 98]);
      expect(b!.x).toBeGreaterThanOrEqual(a!.x + a!.width);
      const replace = await tile.locator("label.order-detail__image-action").boundingBox();
      const remove = await tile.getByRole("button", { name: "删除" + label + " 1" }).boundingBox();
      expect(Math.abs(replace!.x - b!.x)).toBeLessThan(3);
      expect(Math.abs(replace!.y + replace!.height - b!.y - b!.height)).toBeLessThan(3);
      expect(Math.abs(remove!.x + remove!.width / 2 - b!.x - b!.width)).toBeLessThan(8);
      expect(Math.abs(remove!.y + remove!.height / 2 - b!.y)).toBeLessThan(8);
      const removeButton = tile.getByRole("button", { name: "删除" + label + " 1" });
      await removeButton.click();
      const confirm = page.getByRole("dialog", { name: "移除附件" });
      await confirm.getByRole("button", { name: "取消" }).click();
      await expect(tile).toBeVisible();
      await removeButton.click();
      await confirm.getByRole("button", { name: "确认移除" }).click();
      await expect(tile).toHaveCount(0);
    }
    const add = page.getByRole("button", { name: "添加图片", exact: true });
    await expect(add).toHaveCount(1);
    for (const count of [1, 2]) {
      await add.click();
      const dialog = page.getByRole("dialog", { name: "添加支付凭证" });
      await dialog.getByLabel("选择支付凭证").setInputFiles({ name: "凭证.png", mimeType: "image/png", buffer: png });
      await dialog.getByRole("button", { name: "保存凭证" }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("button", { name: "编辑支付凭证" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "替换支付凭证" })).toHaveCount(count);
      const item = page.locator(".proof-gallery__item").filter({ has: page.getByRole("button", { name: "删除支付凭证" }) }).last();
      const tile = await item.locator(".proof-gallery__open").boundingBox();
      const remove = await item.getByRole("button", { name: "删除支付凭证" }).boundingBox();
      const upload = await add.boundingBox();
      expect(upload?.width).toBe(98);
      expect(upload?.height).toBe(98);
      expect(tile!.x).toBeGreaterThanOrEqual(upload!.x + upload!.width);
      expect(tile?.width).toBe(98);
      expect(tile?.height).toBe(98);
      expect(Math.abs(remove!.x + remove!.width / 2 - tile!.x - tile!.width)).toBeLessThan(8);
      expect(Math.abs(remove!.y + remove!.height / 2 - tile!.y)).toBeLessThan(8);
    }
    await page.goto("about:blank");
    await page.unroute("**/api/**");
  }
});

test("建单支付凭证上传格和草稿缩略图左右排列，点叉直接移除", { tag: "@mock-ui" }, async ({ page }) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGhgAAAAASUVORK5CYII=", "base64");
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) {
      await page.goto("/#/workbench");
      await page.locator(".ui-entry-card__title").filter({ hasText: "自营·回收" }).click();
    } else {
      await page.goto("/#/business");
      await page.getByRole("button", { name: "新建订单" }).click();
      await page.getByRole("menuitem", { name: "新建回收订单" }).click();
    }
    for (const label of ["支付凭证", "业务凭证"]) {
      const field = page.locator(".order-create-modal .fund-proof-field").filter({ hasText: label }).last();
      await field.locator("input[type=file]").setInputFiles({ name: "付款.png", mimeType: "image/png", buffer: png });
      const preview = field.locator(".fund-proof-preview");
      await expect(preview).toBeEnabled();
      const upload = await field.locator(".ant-upload-select").boundingBox();
      const tile = await preview.boundingBox();
      expect([upload!.width, upload!.height, tile!.width, tile!.height]).toEqual([98, 98, 98, 98]);
      expect(tile!.x).toBeGreaterThanOrEqual(upload!.x + upload!.width);
      expect(tile!.y).toBe(upload!.y);
      await field.locator(".fund-proof-remove").click();
      await expect(preview).toHaveCount(0);
    }
    await page.goto("about:blank");
  }
});
