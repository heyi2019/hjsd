import { captureUiResponses, installUiMock } from "../support/ui-mock";
import { expect, test, type Page } from "@playwright/test";
import { navItem } from "../support/api-stub";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

/**
 * 全叶子走查：覆盖业务、客户、资金、经营和设置的一级导航及二级 Tab，
 * 每个中心的内层 Tab 逐个点入，断言：
 *   1) 该 Tab 获得 aria-selected="true"（真的切过去了，不是点到外壳）；
 *   2) 激活面板可见且非空（挂载出内容，不是白屏/空 pane）；
 *   3) 全程无未捕获 pageerror（前端崩了会在这里现形）。
 *
 * 使用共享界面样例，登录和数据写入由独立联调用例验证。
 * 设置页保留固定的管理员入口断言，同时动态遍历实际渲染的页签。
 */

const REPORT_TABS = {
  "经营总览": ["经营概况", "每日经营", "经营损益"],
  "业务分析": ["业务类型", "订单利润", "客户分析", "游戏分析", "渠道分析"],
  "资金与库存": ["资金效率", "库存分析", "库龄分析", "亏损分析"],
  "人员业绩": ["业绩排行榜", "业绩明细", "分润对账"],
};

const CENTERS: Array<{ nav: string; tabs?: string[]; dynamic?: boolean }> = [
  {
    nav: "业务中心",
    tabs: ["库存中心", "订单台账", "分期与回款"],
  },
  {
    nav: "客户中心",
    tabs: ["客户档案", "合作方（同行/供货方/平台）", "客户需求池"],
  },
  {
    nav: "资金中心",
    tabs: ["总览", "资金明细", "工作室运营", "押金", "对账"],
  },
  {
    nav: "经营中心",
    tabs: Object.entries(REPORT_TABS).flatMap(([group, tabs]) => [group, ...tabs]),
  },
  {
    nav: "设置",
    dynamic: true,
  },
];

/**
 * antd 会给中文 Tab 文案插入空格（与「退 出」按钮同源），故 accessible name
 * 用逐字符 `\s*` 容错匹配，避免 exact 匹配被插空格打断。
 */
function tabByName(page: Page, label: string) {
  return page.getByRole("tab", { name: new RegExp(`^${label.split("").join("\\s*")}$`) });
}

/**
 * 点击某个 Tab 并确认选中，自动处理 antd 的**溢出收纳**与高负载下的点击丢失。
 *
 * 坑 1（溢出收纳）：经营中心 Tab 在 1280 视口下总宽超限时，antd 把尾部 Tab
 * 收进「更多 ⌄」下拉——nav 里残留的
 * 元素点击不生效。按标签在导航可视区域中的实际位置判断是否使用更多菜单。
 *
 * 坑 2（点击被吞）：全量跑时机器高负载（实测 load 27），页面数据渲染期间 antd
 * Tabs 重排会吞掉点击——locator 解析成功、click 不报错，但 aria-selected 仍为
 * false（订单利润 Tab 实测 24 次采样均 false）。故点击后校验，未生效则重试；
 * 溢出判定每次 attempt 重算（布局随负载漂移，不能一次定死）。
 */
async function clickTab(page: Page, label: string) {
  const tab = tabByName(page, label);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await tab.getAttribute("aria-selected") === "true") return;
    const overflowed = await tab.evaluate(node => {
      const viewport = node.closest(".ant-tabs-nav-wrap")?.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return !!viewport && (rect.left < viewport.left - 1 || rect.right > viewport.right + 1);
    });

    const more = tab.locator("xpath=ancestor::*[@role='tablist'][1]").locator(".ant-tabs-nav-more");
    if (overflowed && await more.isVisible()) {
      // 短超时：CI 负载下 click 偶发卡在 actionability 自动等待上，若不限定会
      // 把用例自带 195s 预算悄悄吃光（表现为「超时失败」）。限定 5s 让卡点快速
      // 失败，配合 config 的 retries 廉价重试，整轮不会被一个卡点拖沉。
      await more.click({ timeout: 5000 });
      await page
        .locator(".ant-tabs-dropdown-menu-item", { hasText: label })
        .first()
        .click({ timeout: 5000 });
    } else {
      await tab.scrollIntoViewIfNeeded({ timeout: 5000 });
      await tab.click({ timeout: 5000 });
    }

    if ((await tab.getAttribute("aria-selected").catch(() => null)) === "true") {
      return;
    }
  }
  // 三次未生效：交回调用方的 expect(tab).toHaveAttribute 产出明确失败，
  // 不在此处 force click——那会把「真的点不上」伪装成通过。
}

async function enterApp(page: Page) {
  await page.goto("/");
  await expect(navItem(page, "工作台")).toBeVisible();
}

/**
 * 动态读取「设置」页真实渲染的 Tab 清单：可见 Tab + 溢出收纳到「更多 ⌄」下拉的 Tab，
 * 一并返回。避免硬编码 Tab 清单过时（如「表单字段」曾错写成旧字段，且漏掉权限门控的编号序列）。
 *
 * 选标签用 textContent 并压平空白——antd 会给中文 Tab 插空格（与「退 出」同源）；
 * textContent 不受滚动/可见性影响，竖向（tabPosition=left）或横向溢出都读到全量。
 */
async function readSettingsTabs(page: Page): Promise<string[]> {
  const names: string[] = [];
  const visible = page.locator(".settings-tabs .ant-tabs-tab");
  const count = await visible.count();
  for (let i = 0; i < count; i += 1) {
    const text = (await visible.nth(i).textContent())?.replace(/\s+/g, "") ?? "";
    if (text) names.push(text);
  }
  const more = page.locator(".settings-tabs .ant-tabs-nav-more");
  // 桌面端设置页为竖向（tabPosition=left）Tabs，溢出收纳的「更多 ⌄」按钮在 DOM 中存在
  // 但被隐藏（display:none），count() 恒 > 0 却不可点击——必须先用 isVisible() 判定，
  // 否则会误点到隐藏按钮导致 timeout。竖向布局下所有 Tab 本就全部可见，无需走「更多」路径。
  if ((await more.first().isVisible().catch(() => false))) {
    await more.first().click();
    const items = page.locator(".ant-tabs-dropdown .ant-tabs-dropdown-menu-item");
    const ic = await items.count();
    for (let i = 0; i < ic; i += 1) {
      const text = (await items.nth(i).textContent())?.replace(/\s+/g, "") ?? "";
      if (text) names.push(text);
    }
    await page.keyboard.press("Escape");
  }
  return [...new Set(names)];
}

for (const center of CENTERS) {
  test(`全叶子走查：${center.nav}（${center.dynamic ? "动态读取" : `${center.tabs!.length} 个`} Tab）`, { tag: "@mock-ui" }, async ({ page }) => {
    // 本用例逐 Tab 依次切换并各做两次断言，耗时随 Tab 数线性增长。
    // 正常负载下约 8s，但全量串行跑 + 机器有其它负载（同机并行 vite/build 进程）时会
    // 明显变慢，曾出现顶到预算超时、单独跑却秒过 的 flaky。这里按 Tab 数给足预算
    // （15s/Tab，约实测上限 2x 余量；下限 60s），不放松任何断言——超时只用来区分
    // 「慢」与「真的走不通」（真卡住远超时仍会失败）。
    test.setTimeout(Math.max(60_000, (center.dynamic ? 13 : center.tabs!.length) * 15_000));

    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const dailyDate = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    if (center.nav === "经营中心") {
      await page.route("**/api/reports/daily-pnl?**", (route) => route.fulfill({ json: { items: [{
        date: dailyDate, order_count: 1, recognized_order_count: 1, inbound_order_count: 1, inbound_occupied: "0.00",
        outbound_order_count: 1, outbound_profit: "50.00", new_customer_count: 0, new_lead_count: 0,
        recognized_income: "100.00", recognized_expense: "50.00", net_profit: "50.00",
      }] } }));
      await page.route("**/api/reports/commission?**", async (route) => {
        const params = new URL(route.request().url()).searchParams;
        if (params.get("all_people") !== "true" || params.get("limit") !== "1") return route.fallback();
        return route.fulfill({ json: {
          order_groups: [], people: [{ user_id: 1, user_name: "甲", is_active: true }, { user_id: 2, user_name: "乙", is_active: true }],
          people_summary: [{ user_id: 1, user_name: "甲", order_count: 1, profit_base: "50.00" }, { user_id: 2, user_name: "乙", order_count: 1, profit_base: "-20.00" }],
          pending_order_count: 0, unconfigured_order_count: 0, total: { order_count: 2, profit_base: "30.00" },
        } });
      });
    }

    await enterApp(page);
    await navItem(page, center.nav).click();
    await expect(navItem(page, center.nav)).toHaveAttribute("aria-current", "page");

    if (center.dynamic) await expect(page.locator(".settings-tabs .ant-tabs-tab").first()).toBeVisible();
    const labels = center.dynamic ? await readSettingsTabs(page) : center.tabs!;
    if (center.nav === "设置") {
      expect(labels).toEqual(expect.arrayContaining(["业务字典", "配置中心", "订单导入", "人员与团队", "审计记录", "外观"]));
    }
    for (const label of labels) {
      await clickTab(page, label);
      const tab = tabByName(page, label);
      await expect(tab).toHaveAttribute("aria-selected", "true");

      // 激活面板可见：不能直接用 .ant-tabs-tabpane-active——页面存在嵌套 Tabs
      // （如设置面板内部还有嵌套子 Tab），类选择器会
      // 命中多个触发 strict mode violation。按 tabpanel 的 accessible name
      // （aria-labelledby → 外层 tab）定位，天然限定到被点的这个叶子。
      const pane = page.getByRole("tabpanel", {
        name: new RegExp(`^${label.split("").join("\\s*")}$`),
      });
      await expect(pane).toBeVisible();
      // 通过完整样式链检查紧凑卡片，防止全局 Card 内边距覆盖页面间距。
      if (["库存中心", "客户档案", "总览", "经营概况", "审计记录"].includes(label)) {
        const body = pane.locator(".ui-list-card--summary:visible > .ant-card-body").first();
        await expect(body).toHaveCSS("padding-top", "8px");
        await expect(body.locator("..").locator(":scope > .ant-card-head")).toHaveCSS("min-height", "0px");
      }
      if (center.nav === "经营中心" && ["经营概况", "经营损益"].includes(label)) {
        const filters = pane.getByRole("button", { name: "筛选", exact: true });
        await expect(filters).toHaveAttribute("aria-expanded", "false");
        await expect(pane.getByRole("button", { name: "本期", exact: true })).toBeVisible();
        await filters.click();
        await expect(pane.getByPlaceholder("开始日期")).toBeVisible();
        await filters.click();
        await expect(pane.getByPlaceholder("开始日期")).toBeHidden();
      }
      if (center.nav === "经营中心" && label === "每日经营") {
        const filters = pane.getByRole("button", { name: "筛选", exact: true });
        await expect(filters).toHaveAttribute("aria-expanded", "false");
        await filters.click();
        await expect(pane.getByRole("combobox", { name: "团队筛选" })).toBeVisible();
        await expect(pane.getByRole("img", { name: "近30日已核算订单利润趋势" })).toBeVisible();
        const detailsHelp = pane.getByRole("button", { name: "每日经营明细说明" });
        await detailsHelp.hover();
        await expect(page.getByRole("tooltip")).toContainText("新增客户和需求按创建日期统计");
        await page.mouse.move(0, 0);
        await expect(page.getByRole("tooltip")).toBeHidden();
        await detailsHelp.click();
        await expect(page.getByRole("tooltip")).toContainText("新增客户和需求按创建日期统计");
        await page.mouse.click(0, 0);
        const dailyViewport = page.viewportSize();
        await page.setViewportSize({ width: 320, height: 640 });
        await detailsHelp.click();
        await expect(page.getByRole("tooltip")).toContainText("新增客户和需求按创建日期统计");
        await page.mouse.click(0, 0);
        if (dailyViewport) await page.setViewportSize(dailyViewport);
        await pane.getByRole("img", { name: "近30日已核算订单利润趋势" }).hover();
        await expect(pane.locator(".desktop-trend__tooltip")).toContainText(/\d{4}-\d{2}-\d{2}：-?\d+\.\d{2} 元/);
        if (await filters.getAttribute("aria-expanded") !== "true") await filters.click();
        await expect(pane.locator(".ui-filter-bar").getByRole("combobox", { name: "团队筛选" })).toBeVisible();
        for (const column of ["入库订单", "入库资金占用", "出库订单", "已核算订单利润"]) {
          await expect(pane.getByRole("columnheader", { name: column })).toBeVisible();
        }
        const originalStart = await pane.locator(".ant-tabs-tabpane-active .ant-picker-input input").nth(0).inputValue();
        const originalEnd = await pane.locator(".ant-tabs-tabpane-active .ant-picker-input input").nth(1).inputValue();
        await pane.getByRole("button", { name: dailyDate, exact: true }).click();
        const dateInputs = pane.locator(".ant-tabs-tabpane-active .ant-picker-input input");
        await filters.click();
        await expect(dateInputs.nth(0)).toHaveValue(dailyDate);
        await expect(dateInputs.nth(1)).toHaveValue(dailyDate);
        await pane.getByRole("tab", { name: "每日明细" }).click();
        await pane.getByRole("button", { name: "上期" }).click();
        await pane.getByRole("button", { name: "本期" }).click();
        await pane.getByRole("tab", { name: "分润排行榜" }).click();
        await filters.click();
        await expect(dateInputs.nth(0)).toHaveValue(originalStart);
        await expect(dateInputs.nth(1)).toHaveValue(originalEnd);
        await expect(pane.getByRole("combobox", { name: "团队筛选" })).toBeVisible();
        await expect(pane.locator(".ui-filter-bar").getByRole("combobox", { name: "团队筛选" })).toBeVisible();
        await expect(pane.getByRole("heading", { name: "分润排行榜 · 所选期间" })).toBeVisible();
        await expect(pane.getByRole("combobox", { name: "人员筛选" })).toBeVisible();
        await expect(pane.locator(".ui-filter-bar").getByRole("combobox", { name: "人员筛选" })).toBeVisible();
        await expect(pane.getByRole("img", { name: "甲 分润 50.00" })).toBeVisible();
        await expect(pane.getByRole("img", { name: "乙 分润 -20.00" })).toBeVisible();
        const viewport = page.viewportSize();
        await page.setViewportSize({ width: 320, height: 640 });
        const chart = pane.locator(".commission-ranking-chart");
        await expect.poll(() => chart.evaluate((node) => {
          const bars = Array.from(node.querySelectorAll("svg"));
          return Math.abs(bars[0].getBoundingClientRect().width - bars[1].getBoundingClientRect().width);
        })).toBeLessThanOrEqual(1);
        await expect.poll(() => chart.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        if (viewport) await page.setViewportSize(viewport);
      }
    }

    expect(errors).toEqual([]);
  });
}

test.describe("每日经营手机布局", () => {
  test.use({ serviceWorkers: "block", hasTouch: true, isMobile: true, viewport: { width: 320, height: 680 } });

  test("明细、趋势和排行在窄屏可读，日期与筛选保持联动", { tag: "@mock-ui" }, async ({ page }, testInfo) => {
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    await page.route("**/api/reports/daily-pnl?**", (route) => route.fulfill({ json: { items: [{
      date: day, order_count: 2, recognized_order_count: 2, inbound_order_count: 2, inbound_occupied: "350.00",
      outbound_order_count: 1, outbound_profit: "9876543212345.67", new_customer_count: 1, new_lead_count: 2,
      recognized_income: "1000.00", recognized_expense: "650.00", net_profit: "350.00",
    }] } }));
    await page.route("**/api/reports/commission?**", async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("all_people") !== "true" || params.get("limit") !== "1") return route.fallback();
      return route.fulfill({ json: {
        order_groups: [], people: [{ user_id: 1, user_name: "长姓名测试人员甲", is_active: true }, { user_id: 2, user_name: "乙", is_active: true }],
        people_summary: [{ user_id: 1, user_name: "长姓名测试人员甲", order_count: 3, profit_base: "12345.67" }, { user_id: 2, user_name: "乙", order_count: 1, profit_base: "-20.00" }],
        pending_order_count: 0, unconfigured_order_count: 0, total: { order_count: 4, profit_base: "12325.67" },
      } });
    });
    await page.goto("/#/operations");
    await clickTab(page, "每日经营");
    const daily = page.getByRole("tabpanel", { name: "每日经营", exact: true });
    const trend = daily.getByRole("img", { name: "近30日已核算订单利润趋势" });
    await expect(trend).toBeVisible();
    const date = daily.getByRole("button", { name: day, exact: true });
    await expect(date).toBeVisible();
    const record = daily.locator(".daily-records .h5-record").first();
    await expect(record).toContainText("9,876,543,212,345.67");
    await expect.poll(() => record.locator(".h5-record__summary > div").evaluateAll(fields =>
      fields.map(field => field.getAttribute("data-field-key")))).toEqual([
      "date", "outbound_profit", "inbound_order_count", "outbound_order_count",
    ]);
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 680 }]) {
      await page.setViewportSize(viewport);
      await expect(record.locator('[data-field-key="date"] dd')).toHaveCSS("font-variant-numeric", "tabular-nums");
      const amounts = record.locator('.h5-record__summary [data-field-key="outbound_profit"]');
      await expect(amounts).toHaveCount(1);
      await expect.poll(() => amounts.evaluateAll(fields => fields.every(field => {
        const box = field.getBoundingClientRect();
        const value = field.querySelector("dd")!.getBoundingClientRect();
        return Math.abs(box.right - value.right) <= 1 && value.left >= box.left - 1
          && field.scrollWidth <= field.clientWidth + 1
          && field.querySelector(".ui-money")!.getClientRects().length === 1;
      }))).toBe(true);
    }
    const readout = daily.locator(".daily-trend__readout");
    await trend.focus();
    await expect(readout).toContainText(day);
    await trend.press("ArrowLeft");
    await expect(readout).not.toContainText(day);
    await trend.press("End");
    await expect(readout).toContainText(day);
    await trend.tap({ position: { x: 20, y: 60 } });
    await expect(readout).not.toContainText(day);
    const chosen = await readout.innerText();
    // 纵向滑动由浏览器接管时，恢复用户上一次选中的读数。
    const touch = { pointerType: "touch", pointerId: 7, clientX: await trend.evaluate(el => el.getBoundingClientRect().right - 1) };
    await trend.dispatchEvent("pointerdown", touch);
    await expect(readout).toContainText(day);
    await trend.dispatchEvent("pointercancel", touch);
    await expect(readout).toHaveText(chosen, { useInnerText: true });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("daily-trend-320.png"), fullPage: true });
    await record.locator('[data-field-key="outbound_profit"] button').tap();
    await expect(daily.getByText(`已核算订单 · ${day}`, { exact: true })).toBeVisible();
    await daily.getByRole("button", { name: "返回每日明细" }).tap();
    await expect(date).toBeVisible();
    await record.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("daily-record-320.png"), fullPage: true });
    await record.getByRole("button", { name: "更多字段" }).tap();
    await expect(record.locator('[data-field-key="inbound_occupied"]')).toContainText("350.00");
    await expect(record).toContainText("新增客户数");
    await expect(record).toContainText("核算收入");
    await date.tap();
    const ranking = page.getByRole("region", { name: "分润排行榜" });
    await expect(ranking.getByRole("heading", { name: `分润排行榜 · ${day}` })).toBeVisible();
    await expect(ranking.getByRole("img", { name: "长姓名测试人员甲 分润 12345.67" })).toBeVisible();
    await expect(ranking.getByRole("img", { name: "乙 分润 -20.00" })).toBeVisible();
    await expect(ranking.locator(".commission-ranking-legend")).toHaveText("正分润负分润分润金额（元）");
    await daily.getByRole("tab", { name: "每日明细", exact: true }).tap();
    await expect(readout).toHaveText(chosen, { useInnerText: true });
    await daily.getByRole("tab", { name: "分润排行榜", exact: true }).tap();
    await expect(ranking.getByRole("heading", { name: `分润排行榜 · ${day}` })).toBeVisible();
    const rows = ranking.locator(".commission-ranking-chart__row");
    for (const viewport of [{ width: 320, height: 680 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      await expect.poll(() => rows.evaluateAll((nodes) => nodes.every((node) => {
        const name = node.querySelector("span:first-child")!.getBoundingClientRect();
        const amount = node.querySelector(":scope > .ui-money")!.getBoundingClientRect();
        const bar = node.querySelector("svg")!.getBoundingClientRect();
        const bounds = node.getBoundingClientRect();
        return name.right <= amount.left + 1 && bar.top >= Math.max(name.bottom, amount.bottom) - 1
          && bounds.right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
      }))).toBe(true);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await page.setViewportSize({ width: 320, height: 680 });
    await page.screenshot({ path: testInfo.outputPath("ranking-320.png"), fullPage: true });
    const card = ranking.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-card ')][1]");
    await card.getByRole("button", { name: /^筛选/ }).tap();
    await expect(card.getByRole("combobox", { name: "团队筛选" })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "人员筛选" })).toBeVisible();
    await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "dark"));
    await page.reload();
    await clickTab(page, "每日经营");
    await expect(daily.getByRole("tab", { name: "每日明细" })).toHaveAttribute("aria-selected", "true");
    await daily.getByRole("tab", { name: "分润排行榜", exact: true }).tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(ranking.getByRole("img", { name: "长姓名测试人员甲 分润 12345.67" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ranking-dark-320.png"), fullPage: true });
  });
});

test.describe("手机浏览", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("逐级打开设置、组织管理和配置分组中的功能并返回原菜单", { tag: "@mock-ui" }, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(page.url() + " " + error.message));
    await page.goto("/#/settings");
    const main = page.getByRole("main");
    const menu = main.locator(".h5-page-menu:visible");
    async function visitMenu() {
      const parent = page.url();
      const links = menu.getByRole("link");
      // hash 先于 React 更新，等待子菜单真正挂载再读取当前层入口。
      await expect.poll(() => links.first().getAttribute("href")).toMatch(new RegExp("^" + new URL(parent).hash + "/[^/]+$"));
      await expect.poll(() => links.evaluateAll(nodes => nodes.every(node => {
        const row = node.getBoundingClientRect();
        const icon = node.querySelector(".h5-menu-icon")?.getBoundingClientRect();
        const label = node.querySelector(".h5-menu-label")?.getBoundingClientRect();
        const arrow = node.querySelector(".anticon-right")?.getBoundingClientRect();
        return icon && label && arrow && row.height >= 48 && icon.width === 28 && icon.height === 28
          && icon.right <= label.left && label.right <= arrow.left && arrow.right <= row.right
          && Math.abs(icon.top + icon.height / 2 - arrow.top - arrow.height / 2) <= 1
          && node.scrollWidth <= node.clientWidth + 1;
      }))).toBe(true);
      const targets = await links.evaluateAll(nodes => nodes.map(node => (node as HTMLAnchorElement).href));
      for (const target of targets) {
        await test.step(target.split("#")[1], async () => {
          await menu.locator(`a[href="${new URL(target).hash}"]`).tap();
          await expect(page).toHaveURL(target);
          const header = page.locator(".topbar");
          const back = header.getByRole("button", { name: /^返回/ });
          await expect(back).toBeVisible();
          await expect(header.getByRole("heading")).toHaveCount(1);
          await expect(header.locator(".topbar__brand")).toBeInViewport();
          if (/#\/settings\/(organization|config-center(\/[^/]+)?)$/.test(target)) {
            await visitMenu();
          } else {
            await expect(menu).toHaveCount(0);
            await expect(main.locator(".config-center__content:visible > *:visible, .h5-settings:visible > :not(.h5-drilldown-page):visible").first()).toBeVisible();
            expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), target).toBeLessThanOrEqual(1);
          }
          await back.tap();
          await expect(page).toHaveURL(parent);
        });
      }
    }
    await expect(menu.getByRole("link", { name: "配置中心" })).toBeVisible();
    await visitMenu();
    expect(errors).toEqual([]);
  });

  test("切换业务、客户、资金与经营的全部页签并查看微信获取方式", { tag: "@mock-ui" }, async ({ page }) => {
    const errors: string[] = [];
    let deferredResize = 0;
    page.on("pageerror", error => {
      // WebKit 在换页时可能将尺寸通知延至下一帧。检查布局最终稳定且没有持续循环。
      if (error.message === "ResizeObserver loop completed with undelivered notifications.") deferredResize++;
      else errors.push(page.url() + " " + error.message);
    });
    const filterSizes: { width: number; height: number; font: string; gap: string; padding: string; icon: string }[] = [];
    for (const [route, first] of [["business/inventory", "库存中心"], ["customers", "客户档案"], ["funds", "总览"], ["operations", "经营总览"]]) {
      await page.goto("/#/" + route);
      const main = page.getByRole("main");
      const tabs = main.getByRole("tablist").first().getByRole("tab");
      await expect(tabs.first()).toHaveText(first);
      if (route !== "funds") {
        const filter = main.getByRole("button", { name: /^筛选/ }).first();
        await expect(filter).toBeVisible();
        if (route === "customers") {
          await filter.tap();
          await main.getByRole("button", { name: "全部", exact: true }).tap();
          await filter.tap();
        }
        await expect(filter).toHaveText("筛选");
        await expect.poll(async () => {
          const box = (await filter.boundingBox())!;
          return [Math.round(box.width * 10) / 10, Math.round(box.height * 10) / 10];
        }).toEqual([45, 36]);
        filterSizes.push(await filter.evaluate(node => {
          const { width, height } = node.getBoundingClientRect();
          const { fontSize, gap, paddingInline } = getComputedStyle(node);
          const icon = getComputedStyle(node.querySelector(".anticon")!).fontSize;
          return { width: Math.round(width * 10) / 10, height: Math.round(height), font: fontSize, gap, padding: paddingInline, icon };
        }));
      }
      const labels = await tabs.allTextContents();
      if (route === "customers") expect(labels).not.toContain("微信线索");
      if (route === "funds") expect(labels).toContain("工资发放");
      for (const [index, label] of labels.entries()) {
        await test.step(label, async () => {
          const tab = tabs.nth(index);
          await tab.tap();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          const panel = main.getByRole("tabpanel").first();
          await expect(panel).toHaveText(/\S/);
          await expect(panel.locator(".ant-spin-spinning:visible, .ant-skeleton:visible")).toHaveCount(0);
          await expect.poll(async () => {
            const count = deferredResize;
            const stable = await panel.evaluate(async node => {
              const before = node.getBoundingClientRect();
              await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
              const after = node.getBoundingClientRect();
              return before.width === after.width && before.height === after.height;
            });
            return stable && count === deferredResize;
          }).toBe(true);
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), label).toBeLessThanOrEqual(1);
        });
      }
    }
    console.info("H5 筛选按钮实测（业务、客户、经营）", filterSizes.map(({ width, height }) => `${width} × ${height}`).join(" / "));
    expect(filterSizes).toHaveLength(3);
    expect(filterSizes[0].height).toBe(36);
    expect(filterSizes[1]).toEqual(filterSizes[0]);
    expect(filterSizes[2]).toEqual(filterSizes[0]);
    await page.goto("/#/workbench/acquisition");
    await expect(page.getByRole("region", { name: "AI获客分析" })).toBeVisible();
    await expect(page.getByText(/请在电脑端.*连接微信/)).toBeVisible();
    const header = page.locator(".topbar");
    await expect(header.getByRole("heading", { name: "AI获客分析" })).toBeVisible();
    await expect(header.locator(".topbar__brand")).toBeVisible();
    await header.getByRole("button", { name: "返回工作台" }).tap();
    await expect(page).toHaveURL(/#\/workbench$/);
    expect(errors).toEqual([]);
  });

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
            await expect.poll(() => dialog.evaluate(node => {
              const box = node.getBoundingClientRect();
              const body = node.querySelector(".ant-modal-body")!;
              const mode = node.closest(".h5-modal-sheet.h5-sheet-adaptive");
              return Boolean(mode) && Math.abs(box.bottom - innerHeight) < 2
                && (body.scrollHeight > body.clientHeight + 1 ? Math.abs(box.top) < 2 : box.top > 0);
            })).toBe(true);
            await submit.scrollIntoViewIfNeeded();
            await expect(submit).toBeInViewport({ ratio: 1 });
            await expect.poll(() => submit.evaluate(button => {
              const controls = [...button.closest("form")!.querySelectorAll<HTMLElement>(".ant-form-item-control-input")];
              const last = controls.filter(field => field.offsetHeight).at(-1);
              return Boolean(last && Math.abs(button.getBoundingClientRect().top - last.getBoundingClientRect().bottom - 12) <= 1);
            })).toBe(true);
          }
          if (action === "划转") {
            await dialog.getByRole("button", { name: "确认划转" }).tap();
            await expect(dialog.locator(".ant-form-item-explain-error").first()).toBeVisible();
          }
          for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(size);
            await expect(dialog.locator(".ant-modal-close")).toBeInViewport();
            if (shortForm) {
              await submit.scrollIntoViewIfNeeded();
              await expect(submit).toBeInViewport({ ratio: 1 });
              const fields = dialog.locator(".business-registration-form .ant-form-item-row:visible:has(> .ant-form-item-label > label)");
              await expect.poll(() => fields.count()).toBeGreaterThan(1);
              await expect.poll(() => fields.evaluateAll(rows => {
                const starts = new Map<Element, Map<number, number>>();
                const problems: string[] = [];
                for (const row of rows) {
                  const caption = row.querySelector<HTMLElement>(":scope > .ant-form-item-label > label")!;
                  const label = caption.parentElement!.getBoundingClientRect();
                  const input = row.querySelector(":scope > .ant-form-item-control")!.getBoundingClientRect();
                  const box = row.getBoundingClientRect();
                  if (row.closest(".fund-proof-field")) {
                    const title = row.querySelector(".fund-proof-heading strong");
                    const heading = title?.getBoundingClientRect();
                    const upload = row.querySelector(".fund-proof-upload .ant-upload-select")?.getBoundingClientRect();
                    if (!heading?.width || !upload?.width || title?.textContent !== caption.textContent
                      || heading.bottom > upload.top + 1 || Math.abs(heading.left - upload.left) > 2) {
                      problems.push("凭证标题和上传入口未对齐：" + caption.textContent);
                    }
                    continue;
                  }
                  const group = row.closest(".ant-form-item")!.parentElement!;
                  const column = Math.round(box.left);
                  const offsets = starts.get(group) ?? new Map<number, number>();
                  const expected = offsets.get(column) ?? input.left;
                  if (caption.scrollHeight > caption.clientHeight + 1 || caption.scrollWidth > caption.clientWidth + 1
                    || Math.abs(input.left - label.right - 8) > 1 || Math.abs(input.left - expected) > 1
                    || input.right > box.right + 1 || input.width <= 0) {
                    problems.push(`${caption.textContent} 标签 ${caption.scrollWidth}×${caption.scrollHeight} / ${caption.clientWidth}×${caption.clientHeight}，间距 ${input.left - label.right}，控件起点 ${input.left}，预期 ${expected}`);
                  }
                  offsets.set(column, expected);
                  starts.set(group, offsets);
                }
                return problems;
              })).toEqual([]);
            }
          }
          await dialog.locator(".ant-modal-close").tap();
          await expect(dialog).toBeHidden();
          await expect(tab).toHaveAttribute("aria-selected", "true");
        });
      }
    }
  });
});
