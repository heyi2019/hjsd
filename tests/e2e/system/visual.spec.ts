import { captureUiResponses, installUiMock, uiContacts } from "../support/ui-mock";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dayPeriods, defaultDaySchedule } from "../../../frontend/src/shared/lib/daySchedule";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

async function expectToolbarAction(button: Locator, desktop = false) {
  await expect(button).toHaveCSS("background-image", "none");
  await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const icon = button.locator(".ant-btn-icon");
  await expect(icon).toHaveCSS("border-radius", "50%");
  if (desktop) {
    await expect(icon).toHaveCSS("width", "19px");
    await expect(icon).toHaveCSS("height", "19px");
  }
  await expect.poll(() => button.evaluate(node =>
    node.getBoundingClientRect().height >= 36 && node.scrollWidth <= node.clientWidth + 1
  )).toBe(true);
}

async function expectAdminActions(row: Locator) {
  const buttons = row.locator(".h5-record__actions").getByRole("button");
  await expect(buttons).toHaveCount(3);
  await expect.poll(() => row.evaluate(el => {
    const summary = el.querySelector(".h5-record__summary")!.getBoundingClientRect();
    const rects = Array.from(el.querySelectorAll(".h5-record__actions button"), button => button.getBoundingClientRect());
    return rects.every((r, i) => r.height === 24 && r.top >= summary.bottom && r.top === rects[0].top
      && Math.abs(r.width - rects[0].width) < 1 && (!i || r.left >= rects[i - 1].right) && r.right <= innerWidth);
  })).toBe(true);
}

async function expectH5Filter(button: Locator) {
  await expect(button).toHaveCSS("height", "36px");
  await expect(button).toHaveCSS("border-top-width", "0px");
  await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
}

async function expectCreateTriggerRestored(panel: Locator) {
  const create = panel.getByRole("button", { name: "新增", exact: true });
  await expect(create).toBeFocused();
  await expect.poll(() => create.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    return [rect.top + 1, rect.bottom - 1].every(y => node.contains(document.elementFromPoint(x, y)));
  }), { message: "取消新增后，固定顶栏不遮挡新增按钮" }).toBe(true);
}

async function checkDetailTable(table: Locator, columns: readonly string[], width: number, scrollExpected = width <= 390) {
  await expect(table.getByRole("columnheader")).toHaveText([...columns]);
  await expect.poll(() => table.evaluate((node, shouldScroll) => {
    const content = node.closest<HTMLElement>(".ant-table-content")!;
    const bounds = content.getBoundingClientRect();
    const end = content.scrollWidth - content.clientWidth;
    const headers = node.querySelectorAll("th");
    content.scrollLeft = end;
    const last = headers[headers.length - 1].getBoundingClientRect();
    const atEnd = Math.abs(content.scrollLeft - end) <= 1 && last.right <= Math.min(bounds.right, innerWidth) + 1;
    content.scrollLeft = 0;
    const first = headers[0].getBoundingClientRect();
    return (end > 0) === shouldScroll && ["auto", "scroll"].includes(getComputedStyle(content).overflowX)
      && atEnd && first.left >= Math.max(bounds.left, 0) - 1;
  }, scrollExpected), { message: `${width}px 下完整显示从${columns[0]}到${columns[columns.length - 1]}的字段，超宽时在表内滑动` }).toBe(true);
}

/** 模拟软键盘只改变可视区域。输入框必须留在可滚动正文内，提交按钮必须完整可见。 */
async function checkKeyboardArea(page: Page, field: Locator, submit: Locator, height: number, offsetTop: number) {
  await page.evaluate(({ height, offsetTop }) => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { configurable: true, value: height },
      offsetTop: { configurable: true, value: offsetTop },
    });
    viewport.dispatchEvent(new Event("resize"));
  }, { height, offsetTop });
  await expect.poll(async () => {
    const visible = await field.evaluate(node => {
      const input = node.getBoundingClientRect();
      const body = node.closest(".ant-modal-body")!.getBoundingClientRect();
      return input.top >= body.top - 1 && input.bottom <= body.bottom + 1;
    });
    const footer = (await submit.boundingBox())!;
    return visible && footer.y >= offsetTop && footer.y + footer.height <= offsetTop + height;
  }).toBe(true);
}

/**
 * 等元素几何位置连续两次采样一致再动手。
 * 原因：antd 弹窗入场是 scale 动画、页面还有弹簧入场，固定 waitForTimeout 在快机器上会
 * 恰好卡在动画中间态——此时 getBoundingClientRect 返回缩放后的假尺寸（1200×0.2=240）与假位置，
 * 拖动/缩放断言会随机红绿（实测同一用例两次跑一红一绿）。
 */
async function waitStableGeometry(locator: Locator) {
  // rc-motion 会在渲染后的帧中才给弹窗加进场类；先让进场调度完成，
  // 再等该类移除，避免把动画开始前的短暂静止误判成最终位置。
  await locator.evaluate(async (node) => {
    if (!node.closest(".ant-modal")) return;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  });
  await expect.poll(() => locator.evaluate((node) => {
    const modal = node.closest<HTMLElement>(".ant-modal");
    if (!modal) return true;
    const entering = Array.from(modal.classList).some((name) => /^ant-zoom-(appear|enter)/.test(name));
    return !entering && Math.abs(modal.getBoundingClientRect().width - modal.offsetWidth) < 1;
  }), { timeout: 15000 }).toBe(true);
  // 第一判据：入场 scale 动画是否真的结束——transform 回到单位矩阵。
  // 只在低负载时「连续两次采样一致」不够：全量跑时动画偶发卡顿，两帧相同会被误判为已稳定。
  // 轮询窗口按全量实测放宽：机器 load 27 时 rc-motion 的 rAF 动画可停滞 8s 以上
  // （四边可缩放实测卡在 matrix(0.2) 直至 30s 测试超时），8s 窗口不够。
  await expect
    .poll(() => locator.evaluate((node) => getComputedStyle(node).transform), { timeout: 15000 })
    .toMatch(/^(none|matrix\(1,\s*0,\s*0,\s*1)/);
  // 第二判据：几何位置连续两次采样一致（覆盖页面弹簧入场等非 transform 动效）。
  await expect
    .poll(
      async () => {
        const read = () =>
          locator.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            return `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`;
          });
        const first = await read();
        await new Promise((resolve) => setTimeout(resolve, 120));
        return first === (await read());
      },
      { timeout: 12000 },
    )
    .toBe(true);
}

// 窄窗中标签与输入框可共享两条网格轨道。按同一行可见的完整字段计列，忽略独占一行的备注。
function accountFieldColumns(modal: Locator) {
  return modal.locator(".account-section > .business-registration-section__fields").evaluate((section) => {
    const rows = new Map<number, number>();
    for (const field of section.querySelectorAll(":scope > .ant-form-item")) {
      const { top, width, height } = field.getBoundingClientRect();
      if (!width || !height) continue;
      const row = Math.round(top);
      rows.set(row, (rows.get(row) ?? 0) + 1);
    }
    return Math.max(0, ...rows.values());
  });
}

/**
 * 逐帧拖拽：headless Chrome 会把 mousemove 合并进 rAF，全量套件负载下帧率下降，
 * 即便 steps 拆分也可能被合并丢帧，拖拽位移随机缩水（实测 +120px 只生效 78px）。
 * 每步之间等 16ms 强制走一帧，保证位移与手势一致。
 */
async function dragMouseSteps(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 8,
  onDown?: () => Promise<void>,
): Promise<void> {
  // 先缓慢移到起点（steps 插值确保 pointer 真正落在手柄上），落定后再按下，
  // 给 pointerdown 足够时间被 React 处理器捕获——全量套件负载下 headless 会把过密的
  // pointermove 合并进 rAF，单步 wait 拉长是让每帧位移都被处理、避免位移丢失（实测偶发 0 位移）。
  await page.mouse.move(from.x, from.y, { steps: 3 });
  await page.waitForTimeout(30);
  await page.mouse.down();
  if (onDown) await onDown();
  await page.waitForTimeout(30);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
}

/**
 * 界面功能用例覆盖拖动、缩放、横竖屏布局和页面导航。
 * 纯截图基线与样式测量已按 E2E 功能化口径移除。
 */
async function expectOrderRecovery(page: Page, missing: boolean) {
  let staleResource = true;
  await page.route(/\/assets\/CreateBusinessModal-[^/]+\.js(?:\?.*)?$/, async (route) => {
    if (!staleResource) return route.continue();
    await route.fulfill({
      status: missing ? 404 : 200,
      contentType: missing ? "text/plain" : "text/html",
      headers: { "cache-control": "no-store" },
      body: missing ? "Not found" : "<!doctype html><title>过期资源</title>",
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /自营·回收/ }).tap();
  const error = page.getByRole("alert").filter({ hasText: "表单加载失败" });
  await expect(error).toBeVisible();
  await expect(page.getByRole("button", { name: /代挂/ })).toBeVisible();
  staleResource = false;
  await error.getByRole("button", { name: "重试加载" }).tap();
  const recovered = page.getByRole("dialog", { name: "新建回收订单" });
  await expect(recovered).toBeVisible();
  await recovered.locator(".ant-modal-close").tap();
  await expect(recovered).toBeHidden();
  for (const [entry, title] of [
    ["自营·回收", "新建回收订单"],
    ["提号", "新建提号订单"],
    ["代挂", "新建代挂订单"],
  ]) {
    await page.getByRole("button", { name: new RegExp(entry) }).tap();
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await dialog.locator(".ant-modal-close").tap();
    await expect(dialog).toBeHidden();
  }
  await expect(page.getByRole("button", { name: /代挂/ })).toBeVisible();
}

test.describe("UI visual baseline", () => {
  test.describe("PC 表格明细", () => {
    test.use({ serviceWorkers: "block" });

    test("PC 分润对账默认收起，展开后完整展示右对齐的金额", { tag: ["@mock-ui", "@v-operations-commission"] }, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const order = { order_id: 875, order_no: "HS0875", profit_base: "-9876543.21" };
      const detail = { ...order, user_id: 1, user_name: "分润测试人员", rate: "100.00" };
      await page.route("**/api/reports/commission?*", route => route.fulfill({ json: {
        total: { order_count: 1, profit_base: order.profit_base }, people_summary: [], pending_order_count: 0,
        order_groups: [{ ...order, orders: [detail] }],
      } }));
      await page.goto("/#/operations");
      await page.getByRole("tab", { name: "人员业绩", exact: true }).click();
      await page.getByRole("tab", { name: "分润对账", exact: true }).click();
      const commission = page.getByRole("tabpanel", { name: "分润对账", exact: true });
      const desktopRow = commission.locator(".commission-records .ant-table-row").filter({ hasText: order.order_no });
      const toggle = desktopRow.locator(".ant-table-row-expand-icon");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const table = commission.locator(".ui-table-expanded-content").getByRole("table", { name: "分润明细" });
      const amount = table.getByRole("cell", { name: "-9,876,543.21" });
      await expect(amount).toBeVisible();
      await expect(amount).toHaveCSS("text-align", "right");
    });
  });

  test.describe("登录页后台背景", () => {
    test.use({ serviceWorkers: "block" });

    test("登录页两端同步后台时段、换图和恢复默认", { tag: ["@mock-ui", "@v-login"] }, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.setFixedTime(new Date(2026, 11, 16, 8));

      const morning = "a".repeat(64);
      const replacement = "b".repeat(64);
      const noon = "c".repeat(64);
      let morningImage: string | undefined = morning;
      let noonImage: string | undefined = noon;
      const requestedImages: string[] = [];
      await page.route("**/api/workbench/login-background", route => route.fulfill({ json: { schedule: {
        predawn: { start: "00:00" }, morning: { start: "07:00", image: morningImage },
        noon: { start: "10:00", image: noonImage }, afternoon: { start: "13:00" }, evening: { start: "18:00" },
      } } }));
      await page.route("**/api/workbench/login-background/images/**", route => {
        const request = route.request();
        expect(request.headers().authorization).toBeUndefined();
        requestedImages.push(new URL(request.url()).pathname);
        const asset = request.url().endsWith(replacement) ? "LakeEvening.webp" : "LakeMorning.webp";
        return route.fulfill({ body: readFileSync(resolve(__dirname, `../../../frontend/src/shared/styles/landscape/${asset}`)), contentType: "image/webp" });
      });

      await page.goto("/");
      await page.getByRole("button", { name: "退出登录" }).click();
      await page.getByRole("button", { name: /^退\s*出$/ }).click();
      const login = page.locator(".login-shell--scene");
      const brand = login.locator(".login-aside");
      const paint = () => brand.evaluate(node => getComputedStyle(node, "::before").backgroundImage);
      await expect(login).toHaveAttribute("data-lake", "morning");
      await expect.poll(paint).toContain("blob:");
      expect(requestedImages).toContain(`/api/workbench/login-background/images/morning/${morning}`);
      await expect(brand.getByText("让经营更清晰。", { exact: true })).toBeVisible();
      await expect(brand.getByText("让经营更清晰。", { exact: true })).toHaveCSS("color", "rgb(10, 99, 216)");
      await expect(brand.getByText("让每一步更从容。", { exact: true })).toHaveCount(0);

      for (const [width, height] of [[1440, 900], [1180, 760], [390, 760], [320, 640]]) {
        await page.setViewportSize({ width, height });
        const mobile = width <= 640;
        const card = login.locator(".login-card");
        const submit = login.getByRole("button", { name: "登录", exact: true });
        await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
        await expect(submit).toBeInViewport();
        await expect(submit).toHaveCSS("height", "36px");
        await expect(login.getByLabel("用户名", { exact: true })).toHaveCSS("height", "36px");
        await expect(brand.locator(".login-brand-mark")).toHaveCSS("width", mobile ? "38px" : "46px");
        if (mobile) {
          await expect(card).toHaveCSS("border-radius", "22px");
          await expect.poll(async () => {
            const [scene, form] = await Promise.all([brand.boundingBox(), card.boundingBox()]);
            return scene && form ? Math.round(scene.y + scene.height - form.y) : null;
          }).toBe(35);
        } else {
          await expect(login.locator(".login-layout")).toHaveCSS("border-radius", "28px");
          await expect.poll(() => submit.evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(346);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (width === 1180 || width === 390) {
          await page.screenshot({ path: testInfo.outputPath(`login-scene-${width}.png`), animations: "disabled" });
        }
      }

      const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const originalPaint = await paint();
      morningImage = replacement;
      await refresh();
      await expect.poll(() => requestedImages.includes(`/api/workbench/login-background/images/morning/${replacement}`)).toBe(true);
      await expect.poll(async () => {
        const current = await paint();
        return current.includes("blob:") && current !== originalPaint;
      }).toBe(true);

      await page.clock.setFixedTime(new Date(2026, 11, 16, 10, 1));
      await refresh();
      await expect(login).toHaveAttribute("data-lake", "noon");
      await expect.poll(() => requestedImages.includes(`/api/workbench/login-background/images/noon/${noon}`)).toBe(true);
      await expect.poll(paint).toContain("blob:");
      noonImage = undefined;
      await refresh();
      await expect.poll(paint).toContain("LakeNoon");
      await expect(login.getByRole("heading", { name: "登录工作台", exact: true })).toBeVisible();
    });
  });

  test.describe("双端深色插画", () => {
    test.use({ serviceWorkers: "block" });

    test("三种主题共用五时段和替换图的渐隐样式", { tag: ["@mock-ui", "@v-me", "@v-settings-config", "@v-workbench-overview", "@v-business-inventory", "@v-finance-overview"] }, async ({ page }, testInfo) => {
      await page.clock.setFixedTime(new Date(2026, 11, 16, 14));
      const schedule = { ...defaultDaySchedule, afternoon: { ...defaultDaySchedule.afternoon, image: "a".repeat(64) } };
      await page.route("**/api/workbench/day-schedule", route => route.fulfill({ json: { schedule } }));
      const replacement = resolve(__dirname, "../../../frontend/src/shared/styles/landscape/LakeMorning.webp");
      await page.route("**/api/workbench/day-schedule/images/afternoon/*", route => route.fulfill({
        body: readFileSync(replacement), contentType: "image/webp",
      }));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/#/business/inventory");
      const background = (node: Element, pseudo?: string) => getComputedStyle(node, pseudo).backgroundImage;
      const topbar = page.locator(".topbar.view-head");
      for (const mode of ["light", "dark", "black"]) {
        await page.goto("/#/business/inventory");
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), mode);
        await page.reload();
        await expect(topbar).toHaveAttribute("data-center-header", "true");
        await expect.poll(() => topbar.evaluate(background, "::after")).toContain("blob:");
        await topbar.screenshot({ path: testInfo.outputPath(`scene-${mode}.png`), animations: "disabled" });
        await page.goto("/#/workbench");
        await expect.poll(() => page.locator("[data-workbench-hero]").evaluate(background)).toContain("blob:");
        await page.goto("/#/me");
        await expect(page.getByRole("region", { name: "我的", exact: true })).toBeVisible();
        await expect.poll(() => page.locator(".main:has(.h5-profile--home)").evaluate(background, "::before")).toContain("blob:");
        await expect(topbar).toHaveCSS("box-shadow", "none");
        await page.screenshot({ path: testInfo.outputPath(`my-page-${mode}.png`), animations: "disabled" });
        await page.goto("/#/settings/config-center/preferences/workbench-schedule");
        const preview = page.locator(".workbench-schedule-preview");
        for (const { id, label } of dayPeriods) {
          await page.getByRole("button", { name: `预览${label}`, exact: true }).click();
          await expect(preview).toHaveAttribute("data-lake", id);
          await expect.poll(() => preview.evaluate(background)).toMatch(id === "afternoon" ? /linear-gradient.*blob:/ : /linear-gradient.*\.webp/);
        }
      }
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto("/#/funds");
      await expect(topbar).toHaveCSS("background-image", /^radial-gradient\(/);
      await expect.poll(() => topbar.evaluate(background, "::after")).toContain("blob:");
    });

    test("PC 和 H5 可切换科技黑主题，刷新保留选项", { tag: ["@mock-ui", "@v-me", "@v-settings-config", "@v-settings-appearance", "@v-workbench-overview", "@v-business-inventory", "@v-finance-overview", "@v-business-orders", "@v-business-installments", "@v-business-create", "@v-operations-daily", "@v-customers-profiles"] }, async ({ page }, testInfo) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.setFixedTime(new Date(2026, 11, 16, 14));
      await page.route("**/api/reports/daily-pnl?*", route => route.fulfill({ json: {
        items: [680, 950, 430, -185, 820, 460, 1220, 980, 610, 1380, 1080, 1640].map((profit, index) => ({
          date: `2026-12-${String(index + 5).padStart(2, "0")}`,
          order_count: 3, recognized_order_count: 3, inbound_order_count: 3,
          inbound_occupied: "900.00", outbound_order_count: 3, outbound_profit: profit.toFixed(2),
          recognized_income: (1800 + profit).toFixed(2), recognized_expense: "1800.00", net_profit: profit.toFixed(2),
        })),
      } }));
      const root = page.locator("html");
      const body = page.locator("body");
      for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 960 }]) {
        await page.setViewportSize(viewport);
        const desktop = viewport.width === 1440;
        const showAppearance = async () => {
          if (desktop) await page.getByRole("tab", { name: "外观", exact: true }).click();
        };
        const openAppearance = async () => {
          await page.goto(desktop ? "/#/settings" : "/#/settings/appearance");
          await showAppearance();
        };
        await openAppearance();
        const settings = page.getByRole("radiogroup", { name: "界面主题" });
        await expect(settings.locator(".theme-preview")).toHaveCount(4);
        await expect(settings.locator(".theme-preview").last()).toBeVisible();
        const black = settings.getByRole("radio", { name: "科技黑", exact: true });
        await black.click();
        await expect(black).toBeChecked();
        await expect(root).toHaveAttribute("data-theme", "dark");
        await expect(root).toHaveAttribute("data-dark-surface", "black");
        await expect(body).toHaveCSS("background-color", "rgb(0, 0, 0)");
        await expect(body).toHaveCSS("background-image", "none");
        await page.reload();
        await showAppearance();
        await expect(black).toBeChecked();
        await expect(settings.locator(".ant-radio-wrapper-checked")).toHaveCSS("color", "rgb(89, 229, 255)");
        await expect(page.locator(".settings-record-card > .ant-card-head").filter({ hasText: "界面主题" }))
          .toHaveCSS("background-image", /radial-gradient\(/);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-appearance-${viewport.width}.png`), animations: "disabled" });
        if (desktop) {
          const quickSwitch = page.getByRole("radiogroup", { name: "主题切换" });
          await expect(quickSwitch.getByRole("radio", { name: "科技黑", exact: true })).toHaveAttribute("aria-checked", "true");
          await page.getByRole("tab", { name: "配置中心", exact: true }).click();
          await expect(page.getByRole("navigation", { name: "配置中心导航", exact: true })
            .getByTestId("center-nav-order-types")).toHaveCSS("color", "rgb(89, 229, 255)");
          await expect(page.getByTestId("center-content").locator(".order-type-count")).toBeVisible();
        } else {
          await page.goto("/#/settings");
          await page.getByRole("navigation", { name: "设置项目", exact: true }).getByRole("link", { name: "配置中心", exact: true }).click();
          const groups = page.getByRole("navigation", { name: "配置分组", exact: true });
          await expect(groups).toHaveCSS("background-image", /^radial-gradient/);
          await expect(groups.getByRole("link", { name: "字段配置", exact: true })).toHaveCSS("color", "rgb(238, 246, 255)");
        }
        await page.screenshot({ path: testInfo.outputPath(`tech-black-settings-${viewport.width}.png`), animations: "disabled" });
        await page.goto("/#/workbench");
        await expect(page.getByText("我的业务总览", { exact: true })).toBeVisible();
        await expect(page.getByRole("region", { name: "我的业务总览" })).toHaveAttribute("aria-busy", "false");
        await expect(page.locator(".sidebar .nav-item--active")).toHaveCSS("color", "rgb(89, 229, 255)");
        if (desktop) {
          const taskArt = page.locator(".workbench-tasks .task-inventory .task-art");
          await expect(taskArt).toBeVisible();
          expect(Math.round((await taskArt.boundingBox())!.width)).toBeLessThanOrEqual(112);
        } else {
          await expect(page.locator("[data-workbench-hero] .topbar")).toHaveCSS("box-shadow", "none");
          await expect(page.locator(".workbench-entry-group .ui-entry-card").first()).toHaveCSS("box-shadow", "none");
          await expect(page.locator(".h5-latest-messages")).toHaveCSS("box-shadow", "none");
          await expect.poll(() => page.locator(".sidebar .nav-item--active").evaluate(node =>
            getComputedStyle(node, "::after").backgroundColor)).toBe("rgb(89, 229, 255)");
        }
        await page.screenshot({ path: testInfo.outputPath(`tech-black-workbench-${viewport.width}.png`), animations: "disabled" });
        await page.goto("/#/funds");
        const funds = page.getByRole("tabpanel", { name: "总览", exact: true });
        // 手机总览使用本期资金图标与浅蓝色操作文字，桌面仍使用指标插画。
        await expect(funds.locator(desktop ? ".metric-art" : ".h5-period-icon").first()).toBeVisible();
        const transfer = funds.getByRole("button", { name: "划转", exact: true });
        await expect(transfer).toHaveCSS("color", desktop ? "rgb(89, 229, 255)" : "rgb(155, 201, 255)");
        await expectToolbarAction(transfer, desktop);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-funds-${viewport.width}.png`), animations: "disabled" });
        if (desktop) {
          await page.goto("/#/customers");
          const customers = page.getByRole("tabpanel", { name: "客户档案", exact: true });
          await expectToolbarAction(customers.getByRole("button", { name: "新建客户", exact: true }), desktop);
          const controls = customers.locator(".customer-list-filters").locator(
            ".ui-filter-search, .ant-picker-range, .ui-toolbar-presets, .ui-toolbar-select, .ui-filter-multi, .ui-time-order, .ui-export-button",
          );
          await expect.poll(() => controls.evaluateAll(nodes => {
            const boxes = nodes.map(node => node.getBoundingClientRect());
            return boxes.length === 7 && boxes.every((box, i) => box.height === 36 && box.top === boxes[0].top
              && box.right <= innerWidth && (!i || box.left >= boxes[i - 1].right));
          }), { message: "1440px 客户档案的搜索、日期、快捷期间、状态、操作人、时序与导出同排且不重叠" }).toBe(true);
        }
        await page.goto("/#/business/inventory");
        for (const [key, label] of [["inventory", "库存中心"], ["ledger", "订单台账"], ["collections", "分期与回款"]]) {
          const tab = page.getByRole("tab", { name: label, exact: true });
          if (key !== "inventory") await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          const panel = page.getByRole("tabpanel", { name: label, exact: true });
          await expect(panel.locator(".ui-stat").first()).toBeVisible();
          if (desktop && key !== "collections") await expectToolbarAction(panel.getByRole("button", { name: "新建订单", exact: true }), desktop);
          await page.screenshot({ path: testInfo.outputPath(`tech-black-${key}-${viewport.width}.png`), animations: "disabled" });
        }
        if (!desktop) {
          await page.goto("/#/business/inventory");
          const inventory = page.getByRole("tabpanel", { name: "库存中心", exact: true });
          await expect(inventory.locator(".ant-input-search-button")).toHaveCSS("color", "rgb(89, 229, 255)");
          const brandHeader = page.locator(".topbar.view-head");
          await expect(brandHeader.locator(".topbar__brand")).toBeVisible();
          await expect(brandHeader).toHaveAttribute("data-center-header", "true");
          await expect.poll(() => brandHeader.evaluate(node => {
            const width = Number.parseFloat(getComputedStyle(node, "::after").width);
            return width / node.getBoundingClientRect().width;
          })).toBeGreaterThan(.7);
          await brandHeader.screenshot({ path: testInfo.outputPath("tech-black-inventory-topbar.png"), animations: "disabled" });
        }
        await page.goto("/#/operations");
        const scene = page.locator(desktop ? ".topbar.view-head" : ".topbar:has(.topbar__page)");
        await expect(scene).toBeVisible();
        await expect.poll(() => scene.evaluate(node => getComputedStyle(node, "::after").backgroundImage)).toContain("url(");
        if (desktop) await expect.poll(() => scene.evaluate(node => getComputedStyle(node, "::after").maskImage)).toContain("linear-gradient");
        if (!desktop) await expect(scene).toHaveCSS("box-shadow", "none");
        await scene.screenshot({ path: testInfo.outputPath(`tech-black-topbar-${viewport.width}.png`), animations: "disabled" });
        await page.getByRole("tab", { name: "每日经营", exact: true }).click();
        await expect(page.getByRole("img", { name: "近30日已核算订单利润趋势", exact: true })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-report-${viewport.width}.png`), animations: "disabled" });
        await openAppearance();
        await settings.getByRole("radio", { name: "深色", exact: true }).click();
        await expect(root).toHaveAttribute("data-theme", "dark");
        await expect(root).not.toHaveAttribute("data-dark-surface", "black");
        await expect(body).toHaveCSS("background-color", "rgb(11, 20, 32)");
        await settings.getByRole("radio", { name: "浅色", exact: true }).click();
        await expect(root).toHaveAttribute("data-theme", "light");
      }
    });

    test("科技黑下两端的建单、资金划转和工作台抽屉", { tag: ["@mock-ui", "@v-workbench-overview", "@v-business-create", "@v-finance-overview"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/#/workbench");
        await page.getByRole("button", { name: /自营·回收/ }).click();
        const order = page.getByRole("dialog", { name: "新建回收订单", exact: true });
        await expect(order.locator("#game_account")).toBeVisible();
        await expect(order.locator(".ant-modal-header")).toHaveCSS("background-image", /gradient\(/);
        await expect(order.getByRole("button", { name: "创建订单", exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
        await waitStableGeometry(order);
        await order.screenshot({ path: testInfo.outputPath(`tech-black-register-${width}.png`), animations: "disabled" });
        await order.locator(".ant-modal-close").click();
        await expect(order).toBeHidden();

        await page.getByRole("button", { name: "自定义工作台", exact: true }).click();
        const drawer = page.getByRole("dialog", { name: /自定义工作台/ });
        await expect(drawer.locator(".ant-drawer-header")).toHaveCSS("background-image", /gradient\(/);
        await expect(drawer.getByRole("button", { name: "保存布局", exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
        await waitStableGeometry(drawer);
        await drawer.screenshot({ path: testInfo.outputPath(`tech-black-layout-drawer-${width}.png`), animations: "disabled" });
        await drawer.locator(".ant-drawer-close").click();
        await expect(drawer).toBeHidden();

        await page.goto("/#/funds");
        await page.getByRole("button", { name: "划转", exact: true }).click();
        const transfer = page.getByRole("dialog", { name: width === 390 ? "划转" : "资金账户划转", exact: true });
        const confirm = transfer.getByRole("button", { name: "确认划转", exact: true });
        await expect(confirm).toBeEnabled();
        await expect(confirm).toHaveCSS("color", "rgb(89, 229, 255)");
        await waitStableGeometry(transfer);
        await transfer.screenshot({ path: testInfo.outputPath(`tech-black-transfer-${width}.png`), animations: "disabled" });
        await confirm.click();
        await expect(transfer.locator(".ant-form-item-explain-error").first()).toBeVisible();
        await transfer.locator(".ant-modal-close").click();
        await expect(transfer).toBeHidden();
      }
    });

    test("科技黑下两端资金中心的五个列表页签", { tag: ["@mock-ui", "@v-finance-overview", "@v-finance-cashflow", "@v-finance-studio", "@v-finance-deposits", "@v-finance-payroll", "@v-finance-reconciliation"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      const businessFlow = {
        id: 1, flow_no: "SR00531", order_id: 1, order_no: "HS0001", pool_id: 1,
        amount: "120.00", direction: "IN", occurred_on: "2026-12-04", ledger_type: "BUSINESS", category: "SELL",
      };
      await page.route(/\/api\/cashflows(?:\?|$)/, route => route.fulfill({ json: {
        total: 1, total_in: "120.00", total_out: "0.00", count_in: 1, count_out: 0, items: [businessFlow],
      } }));
      let studioUnavailable = false;
      await page.route(/\/api\/cashflows\/studio-summary(?:\?|$)/, route => {
        if (studioUnavailable) return route.fulfill({ status: 400, json: { code: "VALIDATION_ERROR", message: "工作室收支读取失败" } });
        return route.fulfill({ json: {
          income: "0.00", expense: "48.60", net: "-48.60", count: 1, count_in: 0, count_out: 1,
          items: [{ id: 2, flow_no: "ZC00436", pool_id: 1, occurred_on: "2026-12-04", ledger_type: "STUDIO",
            accounting_attribute: "OPERATING_EXPENSE", category: "房租", direction: "OUT", amount: "48.60", source_type: "MANUAL" }],
        } });
      });
      await page.route(/\/api\/deposits\/page(?:\?|$)/, route => route.fulfill({ json: {
        total: 1, limit: 10, offset: 0, totals: { held: "350.00", paid: "350.00", returned: "0.00", lost: "0.00" },
        items: [{ id: 1, pool_id: 1, ledger_type: "BUSINESS", counterparty_id: 6, counterparty_no: "CP0006",
          customer_id: 2, customer_no: "KH0002", customer_name: "测试客户",
          paid_amount: "350.00", returned_amount: "0.00", remaining_amount: "350.00", lost_amount: "0.00",
          action_history: [{ flow_no: "ZC00437", action: "HOLD", amount: "350.00", occurred_on: "2026-12-04",
            operator: "admin", operator_user_ids: [1] }],
          paid_on: "2026-12-04", status: "PAID", available_actions: ["EDIT", "RETURN", "LOSS"] }],
      } }));
      await page.route(/\/api\/reconciliations\/page(?:\?|$)/, route => route.fulfill({ json: {
        total: 1, limit: 10, offset: 0,
        items: [{ id: 1, pool_id: 1, reconciled_on: "2026-12-04", system_balance: "100.00",
          statement_balance: "80.00", difference: "-20.00", status: "OPEN",
          operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-12-04T09:30:00" }] }],
      } }));

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        if (mobile) await page.goto("/#/funds");
        else await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-dark-surface", "black");
        for (const [title, file] of [
          ["资金明细", "cashflow"], ["工作室运营", "studio"], ["工资发放", "payroll"],
          ["押金", "deposits"], ["对账", "reconciliation"],
        ] as const) {
          studioUnavailable = file === "studio";
          const tab = page.getByRole("tab", { name: title, exact: true });
          await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          const panel = page.getByRole("tabpanel", { name: title, exact: true });
          if (file === "studio") {
            const summary = panel.locator(mobile ? ".ui-stat-row" : ".ui-amount-count-summary");
            await expect(summary.getByText("不可用", { exact: true }).first()).toBeVisible();
            studioUnavailable = false;
            await panel.getByRole("button", { name: "重新加载" }).click();
            await expect(summary.getByText("不可用", { exact: true })).toHaveCount(0);
            await expect(summary.getByText(mobile ? "¥48.60" : "48.60", { exact: true })).toBeVisible();
          }
          if (file === "cashflow" || file === "studio") {
            if (mobile) {
              await expect(panel.locator(".ui-stat-row .ui-stat")).toHaveCount(file === "cashflow" ? 2 : 3);
              await expect(panel.locator(".ui-amount-count-summary")).toHaveCount(0);
            } else {
              const cards = panel.locator(".ui-amount-count-summary__cards");
              await expect(cards.locator(".ui-amount-count-summary__count")).toHaveText(file === "cashflow" ? ["1 笔", "0 笔"] : ["0 笔", "1 笔"]);
              await expect(cards.locator(".ui-amount-count-summary__card").first()).toHaveCSS("border-top-color", /color\(srgb/);
              await expect(panel.locator(".ui-amount-count-summary + .ant-card")).toHaveCSS("margin-block-start", "16px");
            }
          }
          if (!mobile) {
            await expect(tab).toHaveCSS("color", "rgb(89, 229, 255)");
            const header = panel.locator(file === "payroll" ? ".payroll-panel"
              : file === "cashflow" ? ".ant-table-thead > tr > th:not(.ant-table-row-expand-icon-cell, .ant-table-selection-column)"
              : ".ant-card.glass > .ant-card-head").first();
            if (file === "cashflow") await expect(header).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
            else await expect(header).toHaveCSS("background-image", /radial-gradient\(/);
            if (file !== "cashflow") {
              const name = { studio: "记一笔", deposits: "新增占用", reconciliation: "新增对账", payroll: /登记奖金\/扣款|登记历史工资/ }[file];
              await expectToolbarAction(panel.getByRole("button", { name, exact: true }), true);
            }
          }
          if (file === "payroll") {
            await expect(panel.locator(".payroll-period")).toHaveText(/\d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2}/);
            if (mobile) await expect(panel.locator(".payroll-totals")).toHaveCSS("background-image", /radial-gradient\(/);
          } else {
            const records = mobile && (file === "deposits" || file === "reconciliation")
              ? panel.locator(".h5-record") : panel.getByRole("row");
            const row = records.filter({ hasText: {
              cashflow: mobile ? businessFlow.order_no : businessFlow.flow_no,
              studio: "房租", deposits: "CP0006", reconciliation: "2026-12-04",
            }[file] });
            await expect(row).toBeVisible();
            if (file === "reconciliation") await expect(row.getByText("未核销", { exact: true })).toBeVisible();
            if (mobile) {
              const toggle = row.getByRole("button", { name: "展开详情", exact: true });
              if (file === "deposits") {
                await expect(panel.locator(".ui-stat-row .ui-stat__value")).toHaveText(["¥350.00", "¥350.00", "¥0.00", "¥0.00"]);
                const [held, paid, released, lost] = await panel.locator(".ui-stat-row .ui-stat").evaluateAll(cards =>
                  cards.map(card => card.getBoundingClientRect().toJSON()));
                expect(held.bottom).toBeLessThanOrEqual(paid.top + 1);
                expect([released.top, lost.top]).toEqual([paid.top, paid.top]);
                expect(held.width).toBeGreaterThan(2 * paid.width);
                await expect(panel.locator(".h5-finance-heading")).toContainText(/1\s*笔/);
                await expect(toggle).toHaveAttribute("aria-expanded", "false");
                await expect(row.getByRole("button", { name: /^(编辑|释放|登记损失)$/ })).toHaveCount(0);
                const summary = row.locator(".h5-record__summary");
                await expect(summary.locator('[data-field-key="status"] dd')).toBeVisible();
                await expect(summary.locator('[data-field-key="ledger_type"] dd')).toContainText("业务");
                await expect(summary.locator('[data-field-key="counterparty"] dd')).toContainText("CP0006");
                await expect(summary.locator('[data-field-key="customer"] dd')).toContainText("测试客户");
                const field = summary.locator('[data-field-key="remaining"]');
                await expect(field.locator("dd")).toHaveText("¥350.00");
                await expect.poll(() => field.evaluate(node => {
                  const text = document.createRange();
                  text.selectNodeContents(node.querySelector("dt")!);
                  const label = text.getBoundingClientRect();
                  text.selectNodeContents(node.querySelector("dd")!);
                  const amount = text.getBoundingClientRect();
                  return amount.top < label.bottom && label.top < amount.bottom
                    && Math.abs(amount.left - label.right - 4) <= 1;
                }), { message: "押金 remaining 金额紧跟标签" }).toBe(true);
              }
              if (file === "studio") {
                await expect(panel.getByText(/1\s*笔/).first()).toBeVisible();
                await expect(row.getByRole("button", { name: /^(编辑|删除)$/ })).toHaveCount(0);
                await expect(row.locator('[data-field-key="amount"] dd')).toHaveText(/[-−]¥48\.60/);
                await expect.poll(() => row.evaluate(node => {
                  const text = document.createRange();
                  text.selectNodeContents(node.querySelector('[data-field-key="category"] dd')!);
                  const category = text.getBoundingClientRect();
                  text.selectNodeContents(node.querySelector('[data-field-key="amount"] dd')!);
                  const amount = text.getBoundingClientRect();
                  return amount.top < category.bottom && category.top < amount.bottom
                    && Math.abs(amount.left - category.right - 4) <= 1;
                }), { message: "工作室收支金额紧跟科目" }).toBe(true);
              }
              await toggle.click();
              const details = row.locator(".h5-detail-panel");
              await expect(details).toHaveCSS("background-image", /radial-gradient\(/);
              if (file === "deposits" || file === "reconciliation") {
                const history = details.getByRole("table", { name: "动作明细", exact: true });
                await expect(history).toBeVisible();
                if (file === "deposits") {
                  await expect(history.getByRole("row").filter({ hasText: "占用" })).toContainText("350.00");
                } else {
                  await expect(history.getByRole("row").filter({ hasText: "创建" })).toContainText("2026-12-04");
                  await expect(details.getByRole("button", { name: /核\s*销/ })).toBeEnabled();
                }
              }
              if (file === "studio" || file === "deposits") {
                for (const name of file === "studio" ? ["编辑", "删除"] : ["编辑", "释放", "登记损失"]) {
                  await expect(details.getByRole("button", { name, exact: true })).toBeEnabled();
                }
              }
            } else {
              if (file === "deposits") await expect(row.getByRole("button", { name: "登记损失", exact: true })).toBeEnabled();
              await expect(panel.locator(".ui-datatable .ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
            }
          }
          await page.screenshot({ path: testInfo.outputPath(`tech-black-funds-${file}-${width}.png`), animations: "disabled" });
          if (mobile && (file === "deposits" || file === "reconciliation")) {
            await panel.getByRole("button", { name: "收起详情", exact: true }).click();
            await expect(panel.getByRole("table", { name: "动作明细", exact: true })).toBeHidden();
            const action = file === "deposits" ? "登记损失" : "转为校准";
            await expect(panel.getByRole("button", { name: action, exact: true })).toBeHidden();
          }
        }
      }
    });

    test("科技黑下两端的 AI 作图和描述共用主题样式", { tag: ["@mock-ui", "@v-workbench-artwork"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const listing = {
        kind: "DESCRIBE", id: 51, created_by: "测试员工", created_at: "2026-12-16T09:00:00",
        status: "SUCCEEDED", preview_id: null, description_preview: "安卓 QQ · 王者荣耀账号 · 典藏皮肤示例",
        step: "", revision: 1, recovery: "", error: "",
      };
      await page.route(/\/api\/artwork\/runtime(?:\?|$)/, route => route.fulfill({ json: {
        provider: "测试模型", mode: "CLOUD", status: "READY", game_id: 1, game: "王者荣耀",
      } }));
      await page.route(/\/api\/artwork\/jobs(?:\?|$)/, route => route.fulfill({ json: { items: [listing], total: 1 } }));
      let failDetail = false;
      await page.route("**/api/artwork/jobs/51", route => failDetail
        ? route.fulfill({ status: 503, json: { message: "作品暂时无法读取" } })
        : route.fulfill({ json: {
        ...listing, inputs: [], versions: [51], instructions: listing.description_preview,
        result: { description: listing.description_preview },
      } }));

      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await page.goto("/#/workbench");
        await page.getByRole("button", { name: "AI作图", exact: true }).click();
        const art = page.locator(".art-page");
        const picker = art.locator(".art-compose .art-picker:visible");
        await expect(picker).toHaveCSS("background-image", /radial-gradient\(/);
        await expect(art.locator(".ant-card-head:visible")).toHaveCSS("background-image", /radial-gradient\(/);
        await expect(art.getByRole("button", { name: "AI 一键作图" })).toBeDisabled();
        await picker.locator("input").focus();
        await expect(picker).toHaveCSS("outline-color", "rgb(89, 229, 255)");
        await page.screenshot({ path: testInfo.outputPath(`tech-black-ai-artwork-${width}.png`), animations: "disabled" });

        await art.getByRole("tab", { name: "AI描述", exact: true }).click();
        await art.getByText("文字输入", { exact: true }).click();
        const input = art.getByRole("textbox", { name: "账号原文" });
        await input.fill(listing.description_preview);
        await expect(input).toHaveValue(listing.description_preview);
        await expect(art.getByText("文字输入", { exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
        await page.screenshot({ path: testInfo.outputPath(`tech-black-ai-describe-${width}.png`), animations: "disabled" });

        await art.getByText("作品库", { exact: true }).click();
        const work = art.getByRole("link").filter({ hasText: listing.description_preview });
        await expect(work).toHaveCSS("background-image", /radial-gradient\(/);
        failDetail = true;
        await work.click();
        await expect(page.getByRole("button", { name: "重新加载", exact: true })).toBeVisible();
        failDetail = false;
        await page.getByRole("button", { name: "重新加载", exact: true }).click();
        await expect(art.getByRole("textbox", { name: "账号描述" })).toHaveValue(listing.description_preview);
        await expect(art.locator(".art-detail")).toHaveCSS("background-image", /radial-gradient\(/);
      }

      for (const theme of ["dark", "light"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.goto("/#/workbench/artwork");
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const picker = page.locator(".art-page .art-compose .art-picker:visible");
        await expect(picker).toBeVisible();
        await expect(picker).not.toHaveCSS("background-image", /radial-gradient\(/);
      }
    });

    test("科技黑下两端的 AI 找号和获客会话", { tag: ["@mock-ui", "@v-workbench-overview", "@v-workbench-acquisition"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/ai-finder/search", route => route.fulfill({ json: {
        filters: { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["皮肤多"], exclude_keywords: [] },
        items: [{ id: 1, title: "示例账号", price: "1200.00", sub_title: "安卓 QQ · 皮肤资料已核实", image: null,
          source_url: "https://example.invalid/1", match_score: 100, matched_conditions: ["安卓QQ", "预算"], missed_conditions: [] }],
        scanned: 1, matched: 1, ai_parsed: true, notice: null,
      } }));
      await page.route(/\/api\/wechat\/conversations(?:\?|$)/, route => {
        if ([...new URL(route.request().url()).searchParams.values()].includes("查不到的会话")) {
          return route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } });
        }
        return route.fulfill({ json: {
        items: [{ id: 601, name: "演示会话", kind: "PRIVATE", account: "fixture", owner_id: 1, can_manage: false, customer_ids: [] }],
        limit: 20, offset: 0, total: 1,
        } });
      });
      await page.route(/\/api\/wechat\/conversations\/601\/messages(?:\?|$)/, route => route.fulfill({ json: {
        items: [{ id: 602, sent_at: 1797400800, sender: "演示客户", kind: "text", content: "测试会话内容" }],
        limit: 100, offset: 0, total: 1,
      } }));

      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await page.goto("/#/workbench");
        await page.getByRole("button", { name: "AI 找号", exact: true }).click();
        const finder = page.getByRole("dialog", { name: "AI 找号" });
        const find = finder.getByRole("button", { name: "开始找号" });
        await expect(find).toBeDisabled();
        await finder.getByRole("button", { name: "王者荣耀 安卓QQ 3000以内 皮肤多" }).click();
        await expect(find).toHaveCSS("color", "rgb(89, 229, 255)");
        await find.click();
        await expect(finder.getByText("示例账号", { exact: true })).toBeVisible();
        await expect(finder.locator(".ai-finder__card")).toHaveCSS("background-image", /radial-gradient\(/);
        await waitStableGeometry(finder);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-ai-finder-${width}.png`), animations: "disabled" });
        await finder.locator(".ant-modal-close").click();
        await expect(finder).toBeHidden();

        await page.getByRole("button", { name: "AI获客分析", exact: true }).click();
        const acquisition = page.getByRole("region", { name: "AI获客分析" });
        await expect(acquisition.getByRole("tab", { name: "会话管理" })).toHaveCSS("color", "rgb(89, 229, 255)");
        await expect(acquisition.locator(".wechat-workspace")).toHaveCSS("background-image", /radial-gradient\(/);
        const conversation = acquisition.getByRole("row").filter({ hasText: "演示会话" });
        await expect(conversation).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-ai-acquisition-${width}.png`), animations: "disabled" });
        await conversation.getByRole("button", { name: "查看聊天" }).click();
        const chat = page.getByRole("dialog", { name: /演示会话/ });
        await expect(chat.getByText("测试会话内容", { exact: true })).toBeVisible();
        if (width === 390) {
          const message = chat.getByRole("row").filter({ hasText: "测试会话内容" });
          await message.getByRole("button", { name: "更多字段" }).click();
          await expect(message.locator(".h5-record > .h5-record__fields:not(:first-child)")).toHaveCSS("background-image", /radial-gradient\(/);
        }
        await chat.locator(".ant-modal-close").click();
        const search = acquisition.getByRole("textbox", { name: "搜索会话", exact: true });
        if (!await search.isVisible()) await acquisition.getByRole("button", { name: /^筛选/ }).click();
        await search.fill("查不到的会话");
        await search.press("Enter");
        await acquisition.getByRole("button", { name: "清空会话筛选条件" }).click();
        await expect(conversation).toBeVisible();
        await acquisition.getByRole("tab", { name: "任务记录" }).click();
        await expect(acquisition.locator('.wechat-task-history[aria-label="同步历史"]')).toHaveCSS("background-image", /radial-gradient\(/);
      }
    });

    test("科技黑下两端工作台的消息列表与详情", { tag: ["@mock-ui", "@v-workbench-messages"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const createdAt = "2026-12-16T06:30:00Z";
      const readAt = "2026-12-16T06:35:00Z";
      const reminder = {
        id: 91, title: "库存提醒", message: "订单 HS0039 · 王者荣耀 · 成本 1200.10 · 已超过 7 天",
        notification_type: "INVENTORY_AGING", entity_type: "account", entity_id: "9",
        is_pinned: true, created_at: createdAt, read_at: null,
      };
      const profit = {
        id: 93, title: "订单分润通知", message: "订单 HS0041 已配置分润",
        notification_type: "PROFIT_ALLOCATED", entity_type: "order", entity_id: "41",
        creator_display_name: "测试员工", created_at: createdAt, read_at: readAt,
      };
      let read = false;
      await page.route("**/api/notifications/inbox?*", route => {
        const category = new URL(route.request().url()).searchParams.get("category");
        const items = category === "inventory" ? [{ ...reminder, read_at: read ? readAt : null }]
          : category === "sale" ? [profit] : category === "latest" && !read ? [reminder] : [];
        return route.fulfill({ json: { items, next_cursor: null } });
      });
      await page.route("**/api/notifications/sync-reminders", route => route.fulfill({ json: { created: 0, resolved: 0 } }));
      await page.route("**/api/notifications/read", route => {
        expect(route.request().postDataJSON()).toEqual({ ids: [91], category: "inventory" });
        read = true;
        return route.fulfill({ json: { read_ids: [91], read_at: readAt, next_read_id: null } });
      });
      await page.route("**/api/notifications/profit-details?*", route => route.fulfill({ json: [{
        notification_id: 93, order_no: "HS0041", sale_amount: "300.00", cost_amount: "100.00", allocatable_profit: "150.00",
      }] }));
      await page.route("**/api/reports/commission?*notification_id=93*", route => route.fulfill({ json: {
        total: { order_count: 1, profit_base: "150.00" }, people: [], order_groups: [{
          order_id: 41, order_no: "HS0041", profit_base: "150.00", personnel_profit_base: "60.00",
          inventory_date: "2026-12-10", outbound_date: "2026-12-16",
          orders: [{ order_id: 41, order_no: "HS0041", user_id: 1, user_name: "测试员工", profit_base: "60.00", rate: "40" }],
        }],
      } }));

      for (const width of [390, 1440]) {
        read = false;
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        await page.goto("/#/workbench");
        const inbox = page.getByRole("region", { name: "我的消息", exact: true });
        if (mobile) {
          const preview = inbox.getByRole("region", { name: "最新消息", exact: true });
          await expect(preview.getByText("HS0039", { exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
          await expect(preview.getByText("置顶", { exact: true })).toHaveCSS("background-image", /linear-gradient\(/);
          await inbox.screenshot({ path: testInfo.outputPath("tech-black-message-preview-390.png"), animations: "disabled" });
          await inbox.getByRole("button", { name: "查看全部消息" }).click();
        }
        const inventory = inbox.getByRole("tab", { name: "库存消息", exact: true });
        await inventory.click();
        await expect(inventory).toHaveCSS("color", "rgb(89, 229, 255)");
        const row = inbox.getByRole("button", { name: /HS0039/ });
        const unread = row.getByText("未读", { exact: true });
        await expect(unread).toHaveCSS("background-image", /linear-gradient\(/);
        await expect(unread).toHaveCSS("color", "rgb(89, 229, 255)");
        await inbox.screenshot({ path: testInfo.outputPath(`tech-black-message-inbox-${width}.png`), animations: "disabled" });
        const readResponse = page.waitForResponse(response => response.url().endsWith("/api/notifications/read"));
        await row.click();
        const detail = page.getByRole("dialog", { name: "库存提醒", exact: true });
        await expect(detail.getByText("提醒生成时的记录，当前状态可能已变化")).toBeVisible();
        expect((await readResponse).ok()).toBe(true);
        await detail.locator(".ant-modal-close").click();
        await expect(row.getByText("已读", { exact: true })).toBeVisible();

        await inbox.getByRole("tab", { name: "售出消息", exact: true }).click();
        await inbox.getByRole("button", { name: /HS0041/ }).click();
        const commission = page.getByRole("dialog", { name: "订单分润通知详情", exact: true });
        await expect(commission.locator(".commission-detail-table").getByText("测试员工", { exact: true })).toBeVisible();
        await expect(commission.getByRole("button", { name: "查看订单详情" })).toHaveCSS("color", "rgb(89, 229, 255)");
        await waitStableGeometry(commission);
        if (mobile) {
          for (const value of ["HS0041", "150.00", "300.00", "100.00"]) {
            const cell = commission.locator(".ant-descriptions").getByText(value, { exact: true });
            await expect.poll(() => cell.evaluate(element => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return range.getClientRects().length;
            })).toBe(1);
          }
        }
        await commission.screenshot({ path: testInfo.outputPath(`tech-black-message-commission-${width}.png`), animations: "disabled" });
        if (mobile) {
          await page.setViewportSize({ width: 195, height: 422 });
          await waitStableGeometry(commission);
          const body = commission.locator(".ant-modal-body");
          await expect.poll(() => body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          const amount = commission.locator(".ant-descriptions").getByText("150.00", { exact: true });
          await expect(amount).toBeInViewport({ ratio: 1 });
          await expect.poll(() => amount.evaluate(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length;
          })).toBe(1);
        }
      }

      for (const theme of ["light", "dark"]) {
        read = false;
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const unread = page.getByRole("region", { name: "我的消息", exact: true }).getByText("未读", { exact: true });
        await expect(unread).toBeVisible();
        await expect(unread).not.toHaveCSS("background-image", /linear-gradient\(/);
      }
    });

    test("科技黑下两端的游戏资料库分类和详情", { tag: ["@mock-ui", "@v-settings-config"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const game = { id: 901, value: "G901", name: "王者荣耀", sort_order: 1, is_active: true, is_default: true, channel_regions: [] };
      const entry = { game_id: game.id, revision: 1, aliases: [], hero_id: null, is_active: true };
      const longHero = "用于验证窄屏换行的示例英雄名称";
      const heroes = ["李白", "王昭君", "韩信", "安琪拉", "诸葛亮", "赵云", "花木兰", "大乔", "孙悟空", "貂蝉", "瑶", "小乔", longHero];
      await page.route(/\/api\/game-types(?:\?|$)/, route => route.fulfill({ json: [game] }));
      await page.route(new RegExp(`/api/game-types/${game.id}/catalog(?:\\?.*)?$`), route => route.fulfill({ json: [
        ...heroes.map((name, index) => ({ ...entry, id: index + 1, name, kind: "hero", aliases: index ? [] : ["青莲剑仙、千年之狐、敏锐之力、凤求凰".repeat(5)] })),
        { ...entry, id: 21, kind: "skin", name: "月下剑影", hero_id: 1, rarity: "限定", value_grade: "S" },
        { ...entry, id: 31, kind: "item", name: "皮肤体验卡", aliases: ["体验卡"] },
        { ...entry, id: 41, kind: "term", name: "全皮肤", aliases: ["全皮", "满皮"] },
      ] }));

      const openCatalog = async (mobile: boolean) => {
        await page.goto(mobile ? "/#/settings/config-center/master/game-types" : "/#/settings");
        if (!mobile) {
          await page.getByRole("tab", { name: "配置中心", exact: true }).click();
          await page.getByRole("navigation", { name: "配置中心导航", exact: true }).getByTestId("center-nav-game-types").click();
        }
        const gameRow = page.getByRole("row").filter({ hasText: game.name, has: page.getByRole("button", { name: `${game.name}资料库`, exact: true }) });
        await expect(gameRow).toBeVisible();
        await gameRow.getByRole("button", { name: `${game.name}资料库`, exact: true }).click();
        return page.getByRole("dialog", { name: `${game.name}资料库`, exact: true });
      };

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        const catalog = await openCatalog(mobile);
        const body = catalog.locator(".game-catalog__body");
        const hero = body.getByRole("tab", { name: /^英雄\s*\(/ });
        await expect(hero).toHaveCSS("color", "rgb(89, 229, 255)");
        const entryName = (name: string) => mobile
          ? body.locator('[data-field-key="name"]').getByText(name, { exact: true })
          : body.getByRole("cell", { name, exact: true });
        const firstHero = entryName("李白");
        await expect(firstHero).toBeVisible();
        if (mobile) {
          const row = body.getByRole("row").filter({ hasText: "李白" }).first();
          const aliases = row.locator('[data-field-key="aliases"] dd');
          await expect(aliases).toHaveCSS("-webkit-line-clamp", "2");
          expect((await row.boundingBox())!.width).toBeGreaterThanOrEqual((await body.boundingBox())!.width - 6);
          const collapsed = (await aliases.boundingBox())!.height;
          await row.getByRole("button", { name: "更多字段" }).click();
          await expect.poll(async () => (await aliases.boundingBox())!.height).toBeGreaterThan(collapsed);
          await row.getByRole("button", { name: "收起字段" }).click();
          await body.locator(".ant-pagination-next").click();
          await expect(entryName(longHero)).toBeVisible();
          expect(await body.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
          await body.locator(".ant-pagination-prev").click();
          await expect(firstHero).toBeVisible();
        } else {
          await expect(body.locator(".ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
        }
        for (const [tab, name] of [[/^道具\s*\(/, "皮肤体验卡"], [/^行业术语\s*\(/, "全皮肤"], [/^皮肤\s*\(/, "月下剑影"]] as const) {
          const category = body.getByRole("tab", { name: tab });
          await category.click();
          await expect(category).toHaveCSS("color", "rgb(89, 229, 255)");
          await expect(entryName(name)).toBeVisible();
        }
        await page.screenshot({ path: testInfo.outputPath(`tech-black-catalog-list-${width}.png`), animations: "disabled" });
        const skin = body.getByRole("row").filter({ hasText: "月下剑影" });
        await skin.getByRole("button", { name: /^编\s*辑$/ }).click();
        await expect(body.getByRole("textbox", { name: "标准名称" })).toHaveValue("月下剑影");
        await expect(body.locator(mobile ? ".game-catalog__editor" : ".game-record-editor")).toHaveCSS("background-image", /radial-gradient\(/);
        await body.getByRole("button", { name: "取消编辑", exact: true }).click();
        if (mobile) {
          await skin.getByRole("button", { name: "李白·月下剑影更多操作", exact: true }).click();
          await page.getByRole("menuitem", { name: "参考图 (0)", exact: true }).click();
        } else {
          await skin.getByRole("button", { name: "李白·月下剑影参考图", exact: true }).click();
        }
        const referenceTitle = catalog.getByText("李白·月下剑影 · 参考图（0）", { exact: true });
        await expect(referenceTitle).toBeVisible();
        if (mobile) await expect(referenceTitle).toHaveCSS("color", "rgb(89, 229, 255)");
        else await expect(catalog.locator(".game-catalog__detail > .ui-stack")).toHaveCSS("background-image", /radial-gradient\(/);
        const picker = catalog.locator(".game-catalog__upload");
        await expect(picker).toHaveText("选择参考图");
        await catalog.getByLabel("选择参考图", { exact: true }).focus();
        await expect(picker).toHaveCSS("outline-color", "rgb(89, 229, 255)");
        await expect(catalog.getByRole("button", { name: "上传参考图" })).toBeDisabled();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-catalog-detail-${width}.png`), animations: "disabled" });
        await catalog.getByRole("button", { name: "返回资料库" }).click();
        await expect(skin).toBeVisible();
        await catalog.locator(".ant-drawer-close").click();
        await expect(catalog).toBeHidden();
      }

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.reload();
        const catalog = await openCatalog(false);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(catalog.getByRole("tab", { name: /^英雄\s*\(/ })).not.toHaveCSS("color", "rgb(89, 229, 255)");
      }
    });

    test("手机审计隐藏时间后按对象编号区分记录并尊重列显隐", { tag: ["@mock-ui", "@v-settings-audit"] }, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.route("**/api/audit-logs?*", route => route.fulfill({ json: { total: 1, items: [{
        id: 1, action: "ORDER_DELETE", entity_type: "order", entity_id: "HS0039",
        actor: "demo", actor_display_name: "经办人", occurred_at: "2026-12-16T09:30:00",
      }] } }));
      await page.route("**/api/list-columns", route => route.fulfill({ json: [{
        code: "AUDIT_LOG", columns: [{ key: "occurred_at", is_visible: false }],
      }] }));
      await page.goto("/#/settings/audit");
      const row = page.getByRole("row").filter({ hasText: "删除订单" });
      await expect(row).toContainText("HS0039");
      await row.getByRole("button", { name: "更多字段" }).click();
      await expect(row).not.toContainText("2026-12-16");
    });

    test("科技黑下两端的审计筛选和记录详情", { tag: ["@mock-ui", "@v-settings-audit", "@v-finance-cashflow"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const actor = { actor: "demo", actor_display_name: "演示管理员" };
      const records = [{
        ...actor, id: 1, action: "POOL_DISABLE", entity_type: "Pool", entity_id: "17",
        occurred_at: "2026-12-16T10:00:00", before: { status: "DISABLED" }, after: { status: "ACTIVE" }, reason: "核对后恢复账户",
      }, {
        ...actor, id: 2, action: "ORDER_DELETE", entity_type: "order", entity_id: "HS0039",
        occurred_at: "2026-12-16T09:30:00", reason: "重复登记",
      }, {
        ...actor, id: 3, action: "CASHFLOW_UPDATE", entity_type: "cashflow", entity_id: "SR00123",
        occurred_at: "2026-12-16T09:00:00", before: { amount: "100.00", pool_id: 1 },
        after: { amount: "120.00", pool_id: 1, flow_no: "SR00123" },
      }];
      await page.route("**/api/audit-logs?*", route => {
        const action = new URL(route.request().url()).searchParams.get("action");
        const items = action ? records.filter(row => row.action === action) : records;
        return route.fulfill({ json: { items, total: items.length } });
      });
      await page.route("**/api/audit-logs/actions", route => route.fulfill({ json: { items: records.map(row => row.action) } }));
      await page.route("**/api/audit-logs/entity-types", route => route.fulfill({ json: { items: ["Pool", "order"] } }));
      await page.route("**/api/audit-logs/actors", route => route.fulfill({ json: {
        items: [{ username: actor.actor, display_name: actor.actor_display_name }],
      } }));

      const openAudit = async (mobile: boolean) => {
        await page.goto(mobile ? "/#/settings/audit" : "/#/settings");
        if (!mobile) await page.getByRole("tab", { name: "审计记录", exact: true }).click();
        return page.locator(".audit-panel");
      };

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        const panel = await openAudit(mobile);
        const enabled = panel.locator('.audit-action[data-action="POOL_DISABLE"]');
        const deleted = panel.locator('.audit-action[data-action="ORDER_DELETE"]');
        await expect(enabled).toHaveText("启用资金账户");
        await expect(enabled).toHaveCSS("background-image", /linear-gradient\(/);
        await expect(deleted).toHaveText("删除订单");
        await expect(deleted).toHaveCSS("color", "rgb(248, 113, 113)");
        const row = panel.getByRole("row").filter({ hasText: "启用资金账户" });
        if (mobile) {
          const more = row.getByRole("button", { name: "更多字段" });
          await expect(more).toHaveAttribute("aria-expanded", "false");
          await more.click();
          await expect(row.locator(".h5-record > .h5-record__fields:not(:first-child)")).toHaveCSS("background-image", /radial-gradient\(/);
        } else {
          await expect(panel.locator(".ant-card-head")).toHaveCSS("background-image", /radial-gradient\(/);
          await expect(panel.locator(".ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
        }
        await expect(row.getByText("核对后恢复账户", { exact: true })).toBeVisible();
        await expect(row.getByRole("link", { name: "去处理" })).toHaveAttribute("href", "/#/funds");
        await page.screenshot({ path: testInfo.outputPath(`tech-black-audit-records-${width}.png`), animations: "disabled" });

        if (mobile) {
          await row.getByRole("button", { name: "收起字段" }).click();
          await panel.getByRole("button", { name: "筛选", exact: true }).click();
          await expect(panel.locator(".audit-filter-bar")).toHaveCSS("background-image", /radial-gradient\(/);
        }
        const select = panel.locator(".audit-action-select .ant-select-selector");
        await select.click();
        await expect(page.locator(".ant-select-dropdown:visible").getByText("删除订单", { exact: true })).toHaveCount(0);
        const action = mobile ? "POOL_DISABLE" : "CASHFLOW_UPDATE";
        const label = mobile ? "启用或停用资金账户" : "编辑资金流水";
        const filtered = page.waitForResponse(response => new URL(response.url()).searchParams.get("action") === action);
        await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText(label, { exact: true }).click();
        expect((await filtered).ok()).toBe(true);
        await expect(deleted).toBeHidden();
        if (mobile) await expect(enabled).toBeVisible();
        else {
          await expect(enabled).toBeHidden();
          await panel.getByRole("button", { name: "资金明细" }).click();
          await expect(page.getByText(/100.00 → 120.00/)).toBeVisible();
          await panel.getByRole("button", { name: "资金明细" }).click();
        }
        await expect(select).toHaveCSS("background-image", /linear-gradient\(/);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-audit-filters-${width}.png`), animations: "disabled" });
      }

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.reload();
        const panel = await openAudit(false);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const action = panel.locator('.audit-action[data-action="POOL_DISABLE"]');
        await expect(action).toBeVisible();
        await expect(action).not.toHaveCSS("background-image", /linear-gradient\(/);
      }
    });

    test("科技黑下两端的角色列表和权限编辑", { tag: ["@mock-ui", "@v-settings-users"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const roles = [
        { code: "ADMIN", name: "ADMIN", permissions: ["user.manage"], system: true, is_active: true, user_count: 1 },
        { code: "CUSTOM_EDIT", name: "财务复核员", permissions: ["customer.read", "finance.read"], system: false, is_active: true, user_count: 2 },
        { code: "CUSTOM_DISABLED", name: "旧业务角色", permissions: ["order.create"], system: false, is_active: false, user_count: 0 },
      ];
      const writes: string[] = [];
      await page.route(/\/api\/roles(?:\/|\?|$)/, route => {
        const method = route.request().method();
        if (method === "GET") return route.fulfill({ json: roles });
        writes.push(method);
        return route.abort();
      });

      const openRoles = async (mobile: boolean) => {
        await page.goto(mobile ? "/#/settings/roles" : "/#/settings");
        if (!mobile) await page.getByRole("tab", { name: "角色与权限", exact: true }).click();
        return page.locator(".roles-panel");
      };

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        const panel = await openRoles(mobile);
        const create = panel.getByRole("button", { name: "新增", exact: true });
        await expectToolbarAction(create, !mobile);
        if (mobile) {
          await create.click();
          await panel.getByRole("region", { name: "新增角色" }).getByRole("button", { name: /^取\s*消$/ }).click();
          await expectCreateTriggerRestored(panel);
          const admin = panel.getByRole("row").filter({ hasText: "系统管理员" });
          await expect(admin.locator(".h5-record__actions button")).toHaveCount(0);
          await admin.getByRole("button", { name: "更多字段" }).click();
          await expect(admin.locator('[data-field-key="users"] dd')).toHaveText("1");
          await admin.getByRole("button", { name: "收起字段" }).click();
        }
        const active = panel.getByRole("row").filter({ hasText: "财务复核员" });
        const inactive = panel.getByRole("row").filter({ hasText: "旧业务角色" });
        const count = active.locator(".roles-permission-count");
        await expect(count).toHaveText("2 项");
        await expect(count).toHaveCSS("color", "rgb(89, 229, 255)");
        await expect(active.getByText("启用", { exact: true })).toBeVisible();
        await expect(inactive.getByText("停用", { exact: true })).toBeVisible();
        if (mobile) {
          await expectAdminActions(active);
          await active.getByRole("button", { name: "更多字段" }).click();
          await active.getByRole("button", { name: /^停\s*用$/ }).click();
          await expect(page.getByText("停用角色", { exact: true })).toBeVisible();
          await page.locator(".ant-popconfirm").getByRole("button", { name: /^取\s*消$/ }).click();
          const details = active.locator(".h5-record > .h5-record__fields:not(:first-child)");
          await expect(details).toHaveCSS("background-image", /radial-gradient\(/);
          await expect(details.locator('[data-field-key="users"] dd')).toHaveText("2");
        } else {
          await expect(panel.locator(".ant-card-head")).toHaveCSS("background-image", /radial-gradient\(/);
          await expect(panel.locator(".ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
        }
        await expect(active.getByRole("button", { name: /^删\s*除$/ })).toBeDisabled();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-roles-list-${width}.png`), animations: "disabled" });

        const edit = active.getByRole("button", { name: /^编\s*辑$/ });
        await edit.click();
        const editor = panel.getByRole("region", { name: "编辑角色", exact: true });
        const name = editor.getByRole("textbox", { name: /角色名称$/ });
        await expect(name).toHaveValue("财务复核员");
        if (!mobile) await expect(name).toBeFocused();
        const byPage = editor.getByRole("region", { name: "页面权限" });
        await expect(byPage.getByRole("heading", { name: "业务中心 / 分期与回款" })).toBeVisible();
        await byPage.getByRole("checkbox", { name: "减免", exact: true }).check();
        await expect(byPage.getByRole("checkbox", { name: "延期", exact: true })).not.toBeChecked();
        await name.fill("业务经办人");
        await name.blur();
        await page.screenshot({ path: testInfo.outputPath(`role-page-editor-${width}.png`), animations: "disabled" });
        await name.fill("财务复核员");
        await byPage.getByRole("checkbox", { name: "减免", exact: true }).uncheck();
        await editor.getByText("全部权限", { exact: true }).click();
        const finance = editor.getByRole("group", { name: "资金中心", exact: true });
        await expect(finance).toHaveCSS("background-image", /radial-gradient\(/);
        await expect(finance.getByRole("checkbox", { name: "查看资金", exact: true })).toBeChecked();
        await expect(finance.getByText("查看资金", { exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
        const reports = editor.getByRole("group", { name: "经营中心", exact: true });
        const reportRead = reports.getByRole("checkbox", { name: "查看报表", exact: true });
        await expect(reportRead).not.toBeChecked();
        await reports.getByText("查看报表", { exact: true }).click();
        await expect(reportRead).toBeChecked();
        await expect(reports.getByText("查看报表", { exact: true })).toHaveCSS("color", "rgb(89, 229, 255)");
        if (!mobile) await expect(reports.locator(".roles-permission-group__count")).toHaveText("1/11");
        await finance.scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-roles-edit-${width}.png`), animations: "disabled" });
        const cancel = editor.getByRole("button", { name: /^取\s*消$/ });
        if (mobile) await cancel.click();
        else {
          await cancel.focus();
          await cancel.press("Enter");
        }
        await expect(editor).toBeHidden();
        if (!mobile) await expect(edit).toBeFocused();
        await edit.click();
        await editor.getByText("全部权限", { exact: true }).click();
        await expect(reportRead).not.toBeChecked();
        await cancel.click();
      }
      expect(writes).toEqual([]);

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.reload();
        const panel = await openRoles(false);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const count = panel.locator(".roles-permission-count").filter({ hasText: /^2 项$/ });
        await expect(count).toBeVisible();
        await expect(count).not.toHaveCSS("background-image", /linear-gradient\(/);
      }
    });

    test("科技黑下两端的人员与团队", { tag: ["@mock-ui", "@v-settings-users"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const resources = {
        "/api/users": [{ id: 81, username: "demo_operator", employee_code: "YG0012", display_name: "周小宁", is_active: true,
          role: "CUSTOM_REVIEW", owner_scope: "TEAM", team_ids: [71], pool_ids: [91], must_change_password: false, phone: null }],
        "/api/teams": [
          { id: 71, code: "T01", name: "运营团队", description: "负责日常运营", is_active: true },
          { id: 72, code: "T02", name: "备用团队", description: "历史留档", is_active: false },
        ],
        "/api/pools": [{ id: 91, name: "运营账户", status: "ACTIVE" }],
        "/api/roles": [{ code: "CUSTOM_REVIEW", name: "财务复核员", permissions: ["finance.read"], system: false, is_active: true, user_count: 1 }],
      };
      const writes: string[] = [];
      await page.route(/\/api\/(?:users|teams|pools|roles)(?:\/|\?|$)/, route => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        if (request.method() !== "GET") {
          writes.push(`${request.method()} ${pathname}`);
          return route.abort();
        }
        const rows = resources[pathname as keyof typeof resources];
        return rows ? route.fulfill({ json: rows }) : route.fallback();
      });

      const panel = page.locator(".organization-panel:visible");
      const openPeople = async (mobile: boolean) => {
        await page.goto(mobile ? "/#/settings/organization/users" : "/#/settings");
        if (!mobile) await page.getByRole("tab", { name: "人员与团队", exact: true }).click();
      };
      const checkHeading = async (mobile: boolean) => {
        await expect(panel.locator(".ant-card-head")).toHaveCSS("background-image", /radial-gradient\(/);
        const create = panel.getByRole("button", { name: /^新\s*增$/ });
        await expect(create).toHaveCSS("color", mobile ? "rgb(155, 201, 255)" : "rgb(89, 229, 255)");
        await expectToolbarAction(create, !mobile);
      };
      const expandDetails = async (row: ReturnType<typeof page.getByRole>) => {
        const expand = row.getByRole("button", { name: "更多字段" });
        await expect(expand).toHaveAttribute("aria-expanded", "false");
        await expand.click();
        const collapse = row.getByRole("button", { name: "收起字段" });
        await expect(collapse).toHaveAttribute("aria-expanded", "true");
        await expect(collapse).toHaveCSS("background-image", /linear-gradient\(/);
        const details = row.locator(".h5-record > .h5-record__fields:not(:first-child)");
        await expect(details).toHaveCSS("background-image", /radial-gradient\(/);
        return details;
      };

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        await openPeople(mobile);
        await expect(page.locator("html")).toHaveAttribute("data-dark-surface", "black");
        await checkHeading(mobile);
        const person = panel.getByRole("row").filter({ hasText: "周小宁" });
        if (mobile) {
          await panel.getByRole("button", { name: "新增", exact: true }).click();
          await panel.getByRole("region", { name: "新增用户" }).getByRole("button", { name: /^取\s*消$/ }).click();
          await expectCreateTriggerRestored(panel);
          const reset = person.getByRole("button", { name: "重置密码" });
          await expectAdminActions(person);
          const details = await expandDetails(person);
          await expect(reset).toBeEnabled();
          await expect(details.locator('[data-field-key="team_ids"] dd')).toHaveText("运营团队");
        } else {
          await expect(panel.locator(".ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
          await expect(person.getByRole("cell", { name: "运营团队", exact: true })).toBeVisible();
        }
        await expect(person.getByText("启用", { exact: true })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`tech-black-org-users-${width}.png`), animations: "disabled" });

        await person.getByRole("button", { name: /^编\s*辑$/ }).click();
        const dialog = page.getByRole("dialog", { name: "编辑用户：周小宁", exact: true });
        await expect(dialog.getByRole("textbox", { name: /姓名(?:\s*[:：])?$/ })).toHaveValue("周小宁");
        const team = dialog.locator(".ant-select-selection-item").filter({ hasText: "运营团队" });
        await expect(team).toBeVisible();
        await expect(team).toHaveCSS("background-image", /linear-gradient\(/);
        await waitStableGeometry(dialog);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-org-edit-${width}.png`), animations: "disabled" });
        await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
        await expect(dialog).toBeHidden();

        if (mobile) {
          await page.getByRole("button", { name: "返回人员与团队" }).click();
          await page.getByRole("link", { name: "团队管理" }).click();
        } else {
          const tab = page.getByRole("tab", { name: "团队", exact: true });
          await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          await expect(tab).toHaveCSS("color", "rgb(89, 229, 255)");
        }
        await checkHeading(mobile);
        const active = panel.getByRole("row").filter({ hasText: "运营团队" });
        const inactive = panel.getByRole("row").filter({ hasText: "备用团队" });
        await expect(active.getByText("启用", { exact: true })).toBeVisible();
        await expect(inactive.getByText("停用", { exact: true })).toBeVisible();
        if (mobile) {
          const details = await expandDetails(active);
          await expect(details.locator('[data-field-key="team_type"] dd')).toHaveText("自营");
          await expect(details.locator('[data-field-key="description"] dd')).toHaveText("负责日常运营");
        }
        await page.screenshot({ path: testInfo.outputPath(`tech-black-org-teams-${width}.png`), animations: "disabled" });
        await panel.getByRole("button", { name: /^新\s*增$/ }).click();
        const editor = panel.locator(".organization-create-editor");
        const name = editor.getByRole("textbox", { name: "团队名称", exact: true });
        await name.fill("待取消的团队");
        await editor.getByRole("button", { name: /^取\s*消$/ }).click();
        await expect(editor).toBeHidden();
        if (mobile) await expectCreateTriggerRestored(panel);
        await expect(panel.getByText("待取消的团队", { exact: true })).toHaveCount(0);
      }
      expect(writes).toEqual([]);

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await page.reload();
          await openPeople(width === 390);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(panel.getByText("周小宁", { exact: true })).toBeVisible();
          await expect(panel.locator(".ant-card-head")).not.toHaveCSS("background-image", /radial-gradient\(/);
        }
      }
    });

    test("科技黑下两端的订单导入预检与历史记录", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-imports"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const batch = { id: 81, file_name: "样例导入.csv", actor: "admin", actor_display_name: "示例管理员",
        imported_at: "2026-12-16T10:30:00+08:00", created: 1, updated: 0, skipped: 0, inventories_created: 1,
        status: "imported", reversible: true, reason: null };
      const mutations: string[] = [];
      await page.route(/\/api\/order-imports(?:\/|\?|$)/, route => {
        const request = route.request();
        const { pathname, searchParams } = new URL(request.url());
        if (request.method() === "GET" && pathname.endsWith("/history")) {
          return route.fulfill({ json: { items: [batch], total: 1, limit: Number(searchParams.get("limit")), offset: Number(searchParams.get("offset")) } });
        }
        if (request.method() === "POST" && pathname.endsWith("/preview")) {
          const edited = request.postDataBuffer()?.toString("utf8").includes('"回收价":"100"');
          return route.fulfill({ json: {
            choices: { 业务类型: ["回收", "代挂"] },
            numbering_token: edited ? "preview-numbering-token" : null,
            rows: [{ sheet: "主订单信息", row: 2, edit_index: 0,
              values: { 业务类型: "回收", 回收价: edited ? "100" : "", "游戏账号/产品": "示例账号", 订单备注: "演示" },
              order_no: edited ? "HS0001" : "", action: edited ? "create" : "error",
              errors: edited ? [] : ["请填写回收价"], warnings: [] }],
            available_sections: {}, selected_sections: [], detail_errors: [],
          } });
        }
        if (request.method() === "GET") return route.fallback();
        mutations.push(`${request.method()} ${pathname}`);
        return route.abort();
      });

      const openImport = async (mobile: boolean) => {
        await page.goto(mobile ? "/#/settings/order-import" : "/#/settings");
        if (!mobile) await page.getByRole("tab", { name: "订单导入", exact: true }).click();
      };
      const panel = page.locator(".order-import-panel");
      const pickerButton = panel.locator(".order-import-file__button");
      const caption = panel.locator(".ant-card-head").first();

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        await openImport(mobile);
        await expect(page.locator("html")).toHaveAttribute("data-dark-surface", "black");
        await expect(caption).toHaveCSS("background-image", /radial-gradient\(/);
        await expect(pickerButton).toHaveCSS("background-image", /linear-gradient\(/);
        const current = panel.locator('[aria-current="step"]');
        if (mobile) await expect(current).toContainText("选择文件");
        const history = panel.getByRole("row").filter({ hasText: "样例导入.csv" });
        if (mobile) {
          await history.getByRole("button", { name: "更多字段" }).click();
          await expect(history.getByRole("button", { name: "收起字段" })).toHaveCSS("background-image", /linear-gradient\(/);
          const details = history.locator(".h5-record > .h5-record__fields:not(:first-child)");
          await expect(details).toHaveCSS("background-image", /radial-gradient\(/);
          await expect(details.locator('[data-field-key="result"] dd')).toHaveText("新建 1 · 更新 0 · 跳过 0");
        } else {
          await expect(panel.locator(".ant-table-thead th").first()).toHaveCSS("background-color", /color\(srgb/);
          await expect(history.getByRole("cell", { name: "示例管理员" })).toBeVisible();
        }

        await panel.getByLabel("选择订单文件", { exact: true }).setInputFiles({
          name: "待补价订单.csv", mimeType: "text/csv", buffer: Buffer.from("业务类型,回收价\n回收,"),
        });
        await expect(panel.getByText("待补价订单.csv", { exact: true })).toBeVisible();
        if (mobile) await expect(current).toContainText("预检文件");
        await panel.getByRole("button", { name: "预检文件", exact: true }).click();
        await expect(panel.getByText("请填写回收价", { exact: true })).toBeVisible();
        const execute = panel.getByRole("button", { name: "确认导入", exact: true });
        await expect(execute).toBeDisabled();
        await panel.getByRole("button", { name: /^编\s*辑$/ }).click();
        const editor = page.getByRole("dialog", { name: /编辑订单.*第 2 行/ });
        const save = editor.getByRole("button", { name: "保存并重新预检", exact: true });
        await expect(save).toBeDisabled();
        await editor.getByRole("textbox", { name: "回收价", exact: true }).fill("100");
        await expect(save).toBeEnabled();
        await expect(save).toHaveCSS("color", "rgb(89, 229, 255)");
        await waitStableGeometry(editor);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-import-editor-${width}.png`), animations: "disabled" });
        await save.click();
        await expect(editor).toBeHidden();
        await expect(panel.getByText("预检完成，确认后执行导入", { exact: true })).toBeVisible();
        await expect(execute).toBeEnabled();
        if (mobile) await expect(current).toContainText("确认导入");
        await expect(execute).toHaveCSS("color", "rgb(89, 229, 255)");
        await page.screenshot({ path: testInfo.outputPath(`tech-black-import-panel-${width}.png`), animations: "disabled" });

        if (mobile) {
          await page.goto("/#/settings/config-center/preferences/import-template");
          await panel.getByText("导入模板设置", { exact: true }).click();
        } else {
          await page.getByRole("tab", { name: "配置中心", exact: true }).click();
          await page.getByTestId("center-nav-import-template").click();
        }
        await expect(panel.getByLabel("业务类型来源列", { exact: true })).toBeVisible();
      }
      expect(mutations).toEqual([]);

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await page.reload();
          await openImport(width === 390);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(panel.getByRole("row").filter({ hasText: "样例导入.csv" })).toBeVisible();
          await expect(pickerButton).not.toHaveCSS("background-image", /linear-gradient\(/);
        }
      }
    });

    test("科技黑下两端的版本记录和发布详情", { tag: ["@mock-ui", "@v-settings-version"] }, async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("heijin-theme-mode")) localStorage.setItem("heijin-theme-mode", "black");
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const panel = page.locator(".version-history");
      const current = panel.getByRole("region", { name: "当前版本", exact: true });
      const erpVersion = current.locator(".version-history__version").filter({ hasText: "ERP 系统" }).locator("strong");
      const h5Version = current.locator(".version-history__version--h5 strong");
      const firstRelease = panel.locator(".version-history__list [aria-expanded]").first();
      const openHistory = async (width: number) => {
        await page.setViewportSize({ width, height: width <= 640 ? 844 : 960 });
        await page.goto(width <= 640 ? "/#/settings/version-history" : "/#/settings");
        if (width > 640) await page.getByRole("tab", { name: "版本记录", exact: true }).click();
      };

      for (const width of [360, 390, 720, 1440]) {
        const mobile = width <= 640;
        await openHistory(width);
        await expect(page.locator("html")).toHaveAttribute("data-dark-surface", "black");
        const headings = panel.locator(".ant-card-head");
        await expect(headings).toHaveCount(2);
        for (const heading of await headings.all()) {
          await expect(heading).toHaveCSS("background-image", /radial-gradient\(/);
        }
        await expect(erpVersion).toHaveText(/^V\d+\.\d+\.\d+$/);
        await expect(h5Version).toHaveText(/^V\d+\.\d+\.\d+$/);
        await expect(erpVersion).toHaveCSS("color", "rgb(85, 157, 255)");
        await expect(h5Version).toHaveCSS("color", "rgb(89, 229, 255)");
        await expect.poll(() => current.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)).toBe(2);
        await expect(firstRelease.locator("time")).toHaveAttribute("datetime", /T\d{2}:\d{2}:\d{2}\+08:00$/);
        await expect(firstRelease).toHaveAttribute("aria-expanded", mobile ? "false" : "true");
        if (mobile) {
          await firstRelease.click();
        } else {
          await firstRelease.press("Enter");
          await expect(firstRelease).toHaveAttribute("aria-expanded", "false");
          await firstRelease.press("Enter");
        }
        await expect(firstRelease).toHaveAttribute("aria-expanded", "true");
        await expect(firstRelease).toHaveCSS("background-image", /linear-gradient\(/);
        const details = panel.locator(".version-history__list .ant-collapse-item-active .ant-collapse-content-box").first();
        await expect(details.getByRole("listitem").first()).toBeVisible();
        await expect(details).toHaveCSS("background-image", /radial-gradient\(/);
        if (width === 390 || width === 1440) {
          await expect(details.getByRole("listitem").first()).toBeInViewport();
          await page.screenshot({ path: testInfo.outputPath(`tech-black-version-history-${width}.png`) });
        }
        if (mobile) {
          await firstRelease.click();
          await expect(firstRelease).toHaveAttribute("aria-expanded", "false");
          await page.getByRole("button", { name: "返回设置", exact: true }).click();
          await expect(page).toHaveURL(/#\/settings$/);
        }
      }

      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        for (const width of [390, 1440]) {
          await page.reload();
          await openHistory(width);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(h5Version).toBeVisible();
          await expect(h5Version).not.toHaveCSS("color", "rgb(89, 229, 255)");
        }
      }
    });

    test("两端设置共用科技黑样式，切换字典、AI 与配置项", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-dictionary"] }, async ({ page }) => {
      await page.route("**/api/ai-training/finder", route => route.fulfill({ json: {
        items: [{ id: "training-1", version: 1, game_id: null, input: "示例输入", output: "示例结果",
          correction: "", feedback: "sample", status: "pending", accurate: null, updated_at: "2026-12-16", updated_by: "测试人员" }],
        stats: { total: 1, pending: 1, approved: 0, withdrawn: 0, adopted: 0, corrected: 0, evaluated: 0, accurate: 0 },
      } }));
      await page.route("**/api/ai-finder/samples", route => route.fulfill({ json: {
        items: Array.from({ length: 13 }, (_, i) => ({ id: String(i), version: 1,
          requirement: "话术样例 " + i, expected: { keywords: [], exclude_keywords: [] }, purpose: "train", status: "approved" })),
      } }));
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      const responses: Record<string, object> = {
        "/api/business-dictionary": { overrides: { "business_mode.self": "浏览器验收保留原说明" }, revision: "visual-read" },
        "/api/ai-configuration": { provider: "deepseek", model: "deepseek-flash", has_api_key: true },
        "/api/artwork-settings/model-selection": {
          revision: "visual-read", default_model: "测试视觉模型",
          choices: [{ value: "deepseek:deepseek-flash", label: "DeepSeek Flash · 长名称模型版本 2026-12-18", features: ["acquisition", "finder"] }],
          values: { acquisition: "", artwork: "", description: "", finder: "" },
        },
        "/api/artwork-settings/configuration": { models: [], providers: {}, default_id: null },
        "/api/artwork-settings/devices": [],
        "/api/ai-search-configuration": { website_url: "https://example.com/" },
        "/api/wechat/recognition-settings": { voice_enabled: true, image_enabled: false },
      };
      const mutations: string[] = [];
      await page.route(/\/api\/(?:business-dictionary|ai-configuration|artwork-settings|ai-search-configuration|wechat\/recognition-settings)(?:\/|\?|$)/, route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() !== "GET") {
          mutations.push(path);
          return route.abort();
        }
        return responses[path] ? route.fulfill({ json: responses[path] }) : route.fallback();
      });

      for (const width of [390, 1440]) {
        const mobile = width === 390;
        await page.setViewportSize({ width, height: mobile ? 844 : 960 });
        const openSetting = async (path: string, title: string) => {
          await page.goto(mobile ? `/#/settings/${path}` : "/#/settings");
          if (!mobile) await page.getByRole("tab", { name: title, exact: true }).click();
        };

        await test.step(`${width}px 业务字典`, async () => {
          await openSetting("business-dictionary", "业务字典");
          const dictionary = page.locator(".business-dictionary");
          if (mobile) {
            await expect(dictionary.getByText("浏览器验收保留原说明", { exact: true })).toBeHidden();
            await dictionary.getByText("基础信息", { exact: true }).click();
          }
          await expect(dictionary.getByText("浏览器验收保留原说明", { exact: true })).toBeVisible();
          await expect(dictionary.locator(".ant-descriptions-item-label").first()).toHaveCSS("background-image", /linear-gradient\(/);
          const edit = dictionary.getByRole("button", { name: /^编\s*辑$/ });
          await edit.click();
          const dialog = page.getByRole("dialog", { name: "编辑业务字典说明", exact: true });
          const initial = dialog.getByRole("textbox", { name: "业务模式 · 自营", exact: true });
          await expect(initial).toHaveValue("浏览器验收保留原说明");
          const rebate = dialog.getByRole("tab", { name: "返点规则", exact: true });
          await rebate.click();
          await expect(rebate).toHaveCSS("color", "rgb(89, 229, 255)");
          await dialog.getByRole("textbox", { name: "返点规则 · 买号返点", exact: true }).fill("仅用于取消操作验收");
          await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
          await page.getByRole("dialog", { name: "放弃未保存的修改？" }).getByRole("button", { name: "放弃修改" }).click();
          await expect(dialog).toBeHidden();
          await expect(dictionary.getByText("仅用于取消操作验收", { exact: true })).toHaveCount(0);
        });

        await test.step(`${width}px AI 配置`, async () => {
          await openSetting("ai-configuration", "AI 配置");
          const ai = page.locator(".ai-settings-tabs");
          const acquisition = ai.getByRole("combobox", { name: "AI获客分析", exact: true });
          if (mobile) {
            await expect(acquisition).toHaveCount(0);
            await expect(ai.locator(".ai-feature").first()).toContainText("DeepSeek Flash");
          } else await expect(acquisition).toBeDisabled();
          await expect(ai.locator(".ai-feature").first()).toHaveCSS("background-image", /radial-gradient\(/);
          await ai.getByRole("button", { name: "编辑功能模型", exact: true }).click();
          await expect(acquisition).toBeEnabled();
          if (mobile) {
            const model = ai.locator(".ai-feature").first().locator(".ant-select");
            await expect.poll(() => model.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          }
          await ai.getByRole("button", { name: /^取\s*消$/ }).click();
          if (mobile) await expect(acquisition).toHaveCount(0);
          else await expect(acquisition).toBeDisabled();
          await ai.getByRole("tab", { name: "AI 找号", exact: true }).click();
          await expect(ai.getByRole("textbox", { name: /选号网址/ })).toHaveValue("https://example.com/");
          const capture = ai.getByRole("tab", { name: "AI 获客", exact: true });
          await capture.click();
          await expect(ai.getByRole("switch", { name: "语音转写", exact: true })).toBeChecked();
          await ai.getByRole("tab", { name: "专项训练", exact: true }).click();
          await expect(ai.getByRole("heading", { name: "找号专项样本", exact: true })).toBeVisible();
          const sampleSearch = ai.getByRole("textbox", { name: "搜索专项样本" });
          await sampleSearch.fill("无结果测试");
          await ai.getByRole("button", { name: "清空筛选", exact: true }).click();
          await expect(sampleSearch).toHaveValue("");
          if (!mobile) await ai.getByRole("tab", { name: "话术样本", exact: true }).click();
          const phrases = ai.locator(".ai-finder-samples");
          await expect(phrases.locator(".ai-finder-samples__row")).toHaveCount(10);
          await phrases.locator(".ant-pagination-next button").click();
          await expect(phrases.locator(".ai-finder-samples__row")).toHaveCount(3);
          await ai.getByRole("tab", { name: "AI 用量", exact: true }).click();
          await expect(ai.getByRole("region", { name: "AI 用量与费用", exact: true })).toBeVisible();
        });

        await test.step(`${width}px 配置中心`, async () => {
          await openSetting("config-center/field/form-fields", "配置中心");
          if (!mobile) await page.getByTestId("center-nav-form-fields").click();
          const surface = page.locator(mobile ? ".settings-subpanel.order-form-fields__container" : ".order-form-fields__toolbar");
          await expect(surface).toHaveCSS("background-image", /radial-gradient\(/);
          if (mobile) {
            const row = page.getByRole("row").filter({ hasText: "游戏类型" }).first();
            await row.getByRole("button", { name: "更多字段", exact: true }).click();
            await expect(row.getByRole("button", { name: "收起字段", exact: true })).toHaveCSS("background-image", /linear-gradient\(/);
            await expect(row.locator(".h5-record > .h5-record__fields:not(:first-child)")).toHaveCSS("background-image", /radial-gradient\(/);
            await page.goto("/#/settings/config-center/master/customer-profile");
          } else {
            await page.getByTestId("center-nav-customer-profile").click();
          }
          const tab = page.locator(".dictionary-tabs").getByRole("tab", { name: "需求类型", exact: true });
          await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          await expect(tab).toHaveCSS("color", "rgb(89, 229, 255)");
        });
      }
      expect(mutations).toEqual([]);
    });

    test("PC 配置中心窄窗中分类可滚动且内容标题留在首屏", { tag: ["@mock-ui", "@v-settings-config"] }, async ({ page }) => {
      for (const theme of ["light", "dark", "black"]) {
        await page.setViewportSize({ width: 641, height: 760 });
        await page.goto("/#/settings");
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.reload();
        await page.locator(".settings-tabs > .ant-tabs-nav .ant-tabs-nav-more").click();
        const moreMenu = page.getByRole("listbox", { name: "expanded dropdown" });
        await expect(moreMenu).toBeVisible();
        await expect.poll(() => moreMenu.evaluate(node => {
          const bounds = node.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth + 1;
        })).toBe(true);
        await moreMenu.getByRole("option", { name: "审计记录", exact: true }).click();
        await expect(page.getByRole("tabpanel", { name: "审计记录", exact: true })).toBeVisible();
        await page.reload();
        await expect(page.getByRole("navigation", { name: "业务字典目录" })).toBeVisible();
        await expect(page.locator(".settings-tabs > .ant-tabs-nav .ant-tabs-nav-more")).toBeVisible();
        const config = page.getByRole("tab", { name: "配置中心", exact: true });
        await config.click();
        await expect(config).toHaveAttribute("aria-selected", "true");
        const groups = page.getByRole("navigation", { name: "配置中心导航" }).locator(".config-center__groups");
        await expect.poll(() => groups.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
        const lastConfig = page.getByTestId("center-nav-audit-display");
        await lastConfig.focus();
        await page.keyboard.press("Enter");
        await expect(lastConfig).toHaveAttribute("aria-pressed", "true");
        await expect.poll(() => groups.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
        await expect(page.getByTestId("center-content").getByText("操作日志", { exact: true }).first()).toBeInViewport();
        await page.setViewportSize({ width: 960, height: 760 });
        await expect(groups).toHaveCSS("overflow-y", "auto");
        await page.setViewportSize({ width: 961, height: 760 });
        await expect(groups).toHaveCSS("overflow-y", "visible");
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect.poll(() => groups.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
        await expect(lastConfig).toHaveAttribute("aria-pressed", "true");
      }
    });

    test("PC 和 H5 的统计插画随深浅色调整，保留图形与卡片内容", { tag: ["@mock-ui", "@v-business-inventory", "@v-finance-overview"] }, async ({ page }, testInfo) => {
      const setTheme = async (theme: string) => {
        await page.evaluate(value => localStorage.setItem("heijin-theme-mode", value), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      };
      for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 960 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/funds");
        const funds = page.getByRole("tabpanel", { name: "总览", exact: true });
        const desktop = viewport.width > 640;
        const metric = funds.locator(desktop ? ".funds-total .metric-art" : ".h5-funds-pie__title .h5-funds-wallet");
        await setTheme("light");
        await expect(metric).toBeVisible();
        const highlight = metric.locator("stop").first();
        // 桌面钱包使用白色高光，手机钱包首个渐变色来自主题的 chart-2。
        const light = desktop ? "rgb(255, 255, 255)" : "rgb(10, 132, 255)";
        await expect(highlight).toHaveCSS("stop-color", light);
        await setTheme("dark");
        await expect(metric).toBeVisible();
        await expect(highlight).not.toHaveCSS("stop-color", light);
        if (!desktop) await expect(highlight).toHaveCSS("stop-color", "rgb(100, 168, 255)");
        await expect(highlight).not.toHaveCSS("stop-color", "rgb(0, 0, 0)");
        await page.goto("/#/business/inventory");
        const stock = page.locator('.ledger-metric-art[data-kind="stock"]').first();
        const source = stock.locator('stop[stop-color*="--ledger-art-glint"]').first();
        await expect(stock).toBeVisible();
        const darkHighlight = await source.evaluate(node => getComputedStyle(node).stopColor);
        await stock.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ui-stat-row ')][1]")
          .screenshot({ path: testInfo.outputPath(`dark-stats-${viewport.width}.png`) });
        await setTheme("light");
        await expect(source).not.toHaveCSS("stop-color", darkHighlight);
      }
    });
  });

  test.describe("版本更新提示", () => {
    // Service Worker 的 fetch 不经过 Playwright 页面路由；此处用真实页面和受控发布响应验证提示。
    test.use({ serviceWorkers: "block" });
    test("电脑和手机发现新版本后刷新，完整阅读入口不代替本人确认", { tag: ["@mock-ui", "@v-settings-version", "@v-workbench-overview"] }, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok", app_version: "99.0.0" } }));
      await page.route("**/release-info/99.0.0.json", (route) => route.fulfill({
        json: { version: "99.0.0", published_at: "2026-12-10T18:00:00+08:00" },
      }));
      const version = readFileSync("../VERSION", "utf8").trim();
      await page.route(`**/release-info/${version}.json`, route => route.fulfill({
        json: { version, published_at: "2026-12-10T18:00:00+08:00" },
      }));
      const confirmed = new Set<string>();
      const retried = new Set<string>();
      await page.route("**/api/auth/release-acknowledgement*", route => {
        const request = route.request();
        const write = request.method() === "POST";
        const platform = write ? request.postDataJSON().platform : new URL(request.url()).searchParams.get("platform");
        if (write && !retried.has(platform)) {
          retried.add(platform);
          return route.fulfill({ json: { acknowledged: false } });
        }
        if (write) confirmed.add(platform);
        return route.fulfill({ json: { acknowledged: confirmed.has(platform) } });
      });
      for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/workbench");
        await page.reload();
        const notice = page.getByRole("dialog", { name: "发现新版本" });
        await expect(notice).toContainText("V99.0.0");
        await expect(notice.locator(".ant-modal-content")).toHaveCSS("background-image", /radial-gradient\(/);
        await expect(notice.getByRole("button", { name: "立即刷新" })).toHaveCSS("color", "rgb(89, 229, 255)");
        const health = (route: import("@playwright/test").Route) => route.fulfill({ json: { status: "ok", app_version: version } });
        await page.route("**/api/health", health);
        await notice.getByRole("button", { name: "立即刷新" }).click();
        const updated = page.getByRole("dialog", { name: "宜游轩 ERP 已更新" });
        await updated.getByText(/^H5 V[0-9.]+$/).click();
        await expect(updated.getByText("H5 本次更新")).toBeVisible();
        await expect(updated.locator(".ant-segmented-item-selected")).toHaveCSS("color", "rgb(89, 229, 255)");
        await updated.getByText("V" + version, { exact: true }).click();
        await expect(updated.getByText("本次更新", { exact: true })).toBeVisible();
        await updated.getByText("查看完整更新记录").click();
        await page.keyboard.press("Escape");
        await expect(updated).toBeVisible();
        const platform = viewport.width === 390 ? "h5" : "pc";
        expect(confirmed.has(platform)).toBe(false);
        const acknowledge = updated.getByRole("button", { name: "我知道了" });
        await expect(acknowledge).toHaveCSS("color", "rgb(89, 229, 255)");
        if (platform === "h5") {
          await page.setViewportSize({ width: 195, height: 422 });
          await waitStableGeometry(updated);
          await expect(acknowledge).toBeInViewport({ ratio: 1 });
          await expect(updated.getByRole("button", { name: "收起历史记录" })).toBeInViewport({ ratio: 1 });
        }
        await acknowledge.click();
        await expect(updated.getByRole("alert")).toBeInViewport({ ratio: 1 });
        await expect(acknowledge).toBeInViewport({ ratio: 1 });
        expect(confirmed.has(platform)).toBe(false);
        await acknowledge.click();
        await expect(updated).toBeHidden();
        expect(confirmed.has(platform)).toBe(true);
        await page.unroute("**/api/health", health);
        await expect(page).toHaveURL(/#\/workbench$/);
      }
    });
  });

  test("桌面数据内容保持实底，玻璃透明度仍作用于导航", { tag: ["@mock-ui", "@v-business-inventory"] }, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/#/business/inventory");
    const panel = page.getByRole("tabpanel", { name: "库存中心", exact: true });
    const card = panel.locator(".ant-card").first();
    const stat = panel.locator(".ui-stat").first();
    const table = panel.locator(".ant-table").first();
    const sidebar = page.locator(".sidebar");
    await expect(card).toBeVisible();
    await expect(stat).toBeVisible();
    await expect(table).toBeVisible();

    for (const [theme, surface] of [["浅色", "rgb(255, 255, 255)"], ["深色", "rgb(20, 38, 62)"]] as const) {
      await page.getByRole("radio", { name: theme }).click();
      await page.evaluate(() => document.documentElement.style.setProperty("--glass-alpha", "0.2"));
      const navigationBefore = await sidebar.evaluate((element) => getComputedStyle(element).backgroundColor);
      for (const target of [card, stat, table]) {
        await expect.poll(() => target.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(surface);
      }
      for (const target of [card, stat]) {
        expect(await target.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe("none");
      }
      await page.evaluate(() => document.documentElement.style.setProperty("--glass-alpha", "1.6"));
      for (const target of [card, stat, table]) {
        expect(await target.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(surface);
      }
      expect(await sidebar.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(navigationBefore);
    }
  });

  test.describe("手机数据表面保持原有材质", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    test("手机行内操作深浅色分行，工具栏和弹窗保留标准高度", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-dictionary", "@v-finance-payroll"] }, async ({ page }) => {
      for (const [theme, width] of [["light", 320], ["dark", 392]] as const) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/#/settings");
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.getByText("游戏知识库", { exact: true }).click();
        await expect(page.getByRole("button", { name: "新增游戏类型" })).toHaveCSS("height", "36px");
        const buttons = page.locator(".game-settings-records .h5-record__actions").first().getByRole("button");
        await expect(buttons).toHaveCount(6);
        await expect(buttons.first()).toBeEnabled();
        await expect(buttons.nth(1)).toBeDisabled();
        await expect.poll(() => buttons.evaluateAll(nodes => {
          const rects = nodes.map(node => node.getBoundingClientRect());
          return rects.every(r => r.height === 24 && r.left >= 0 && r.right <= innerWidth)
            && rects[0].top === rects[2].top && rects[3].top === rects[5].top
            && rects[2].bottom <= rects[3].top;
        })).toBe(true);
        const colors = await buttons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
        expect(new Set([colors[0], colors[1], colors[5]]).size).toBe(3);
        await page.goto("/#/funds");
        await page.getByRole("tab", { name: "工资发放" }).click();
        const settings = page.getByRole("button", { name: "发薪日设置" });
        const toolbar = page.locator(".payroll-toolbar");
        await expectToolbarAction(toolbar.getByRole("button", { name: /登记奖金\/扣款|登记历史工资/ }));
        await expectH5Filter(page.getByRole("tabpanel", { name: "工资发放" }).getByRole("button", { name: /^筛选/ }));
        await expect.poll(() => toolbar.getByRole("button").evaluateAll(nodes => {
          const rects = nodes.map(node => node.getBoundingClientRect());
          return rects.length === 3 && rects.every((rect, i) =>
            rect.height === 36 && rect.top === rects[0].top && rect.right <= innerWidth
            && (!i || rect.left >= rects[i - 1].right) && nodes[i].scrollWidth <= nodes[i].clientWidth + 1);
        }), { message: "工资登记、项目和发薪日设置同排且文字完整" }).toBe(true);
        await settings.click();
        const dialog = page.getByRole("dialog", { name: "设置发薪日" });
        const submit = dialog.locator(".h5-form-submit");
        await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
        await expect(submit).toBeInViewport({ ratio: 1 });
        await expect(submit).toHaveCSS("height", "36px");
        await expect.poll(() => submit.evaluate(node => {
          const { backgroundColor, backgroundImage } = getComputedStyle(node);
          return backgroundColor !== "rgba(0, 0, 0, 0)" || backgroundImage !== "none";
        })).toBe(true);
      }
    });

    test("手机库存卡片横竖屏在不同透明度下保持实底", { tag: ["@mock-ui", "@v-business-inventory"] }, async ({ page }) => {
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/business/inventory");
        const panel = page.getByRole("tabpanel", { name: "库存中心", exact: true });
        const card = panel.locator(".ant-card").first();
        await expect(card).toBeVisible();
        for (const alpha of ["0.2", "1"]) {
          await page.evaluate((value) => document.documentElement.style.setProperty("--glass-alpha", value), alpha);
          await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
        }
      }
    });
  });

  test.describe("手机导航", () => {
    // 该组依赖 page.route 注入数据，避免 Service Worker 绕过浏览器请求拦截。
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

    test.describe("资源失效恢复", () => {
    // 拦截网络资源时禁用 service worker，避免缓存绕过 route 模拟。
    test.use({ serviceWorkers: "block" });
    test("手机重新加载建单页面后依次进入回收、提号和代挂表单", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
      await expectOrderRecovery(page, false);
    });

    test("手机更新缺失的建单资源后逐项打开和关闭三个建单入口", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
      await expectOrderRecovery(page, true);
    });

    test("手机重新加载并浏览库存、客户和资金中心的默认页签", { tag: ["@mock-ui", "@v-business-inventory", "@v-finance-overview", "@v-customers-profiles"] }, async ({ page }) => {
      for (const [path, chunk, tab, missing] of [
        ["business/inventory", "OrdersPage", "库存中心", false],
        ["customers", "CustomersPage", "客户档案", true],
        ["funds", "FinancePage", "总览", true],
      ] as const) {
        const targetPage = await page.context().newPage();
        let stale = true;
        let intercepted = false;
        const resource = new RegExp(`/assets/${chunk}-[^/]+\\.js(?:\\?.*)?$`);
        await targetPage.route(resource, async (route) => {
          if (!stale) return route.continue();
          intercepted = true;
          await route.fulfill({
            status: missing ? 404 : 200,
            contentType: missing ? "text/plain" : "text/html",
            headers: { "cache-control": "no-store" },
            body: missing ? "Not found" : "<!doctype html><title>过期资源</title>",
          });
        });
        await targetPage.goto(`/#/${path}`);
        const error = targetPage.getByRole("alert").filter({ hasText: "页面渲染出错" });
        await expect(error).toBeVisible();
        expect(intercepted).toBe(true);
        stale = false;
        await Promise.all([targetPage.waitForEvent("load"), error.getByRole("button", { name: "重新加载" }).tap()]);
        await expect(targetPage.getByRole("tab", { name: tab, exact: true })).toHaveAttribute("aria-selected", "true");
        await expect(targetPage.getByRole("tabpanel", { name: tab, exact: true })).toBeVisible();
        await targetPage.close();
      }
    });
    });

    test("手机深浅色切换页签与库存分段，选中状态一致且横竖屏不裁切", { tag: ["@mock-ui", "@v-business-inventory", "@v-business-orders"] }, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/#/business/inventory");
      for (const theme of ["light", "dark", "black"]) {
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "black" ? "dark" : theme);
        if (theme === "black") await expect(page.locator("html")).toHaveAttribute("data-dark-surface", "black");
        const inventory = page.getByRole("tab", { name: "库存中心", exact: true });
        const orders = page.getByRole("tab", { name: "订单台账", exact: true });
        await orders.tap();
        await expect(orders).toHaveAttribute("aria-selected", "true");
        await expect(inventory).toHaveAttribute("aria-selected", "false");
        await inventory.tap();
        await expect(inventory).toHaveAttribute("aria-selected", "true");
        await page.getByRole("tabpanel", { name: "库存中心" }).getByRole("button", { name: /^筛选/ }).tap();
        const group = page.getByRole("radiogroup", { name: "库存类型筛选" });
        const options = group.locator(".ant-segmented-item");
        await options.nth(1).tap();
        await expect(options.nth(1).getByRole("radio")).toBeChecked();
        await expect(options.first().getByRole("radio")).not.toBeChecked();
        for (const viewport of [{ width: 320, height: 667 }, { width: 844, height: 390 }]) {
          await page.setViewportSize(viewport);
          const selected = group.locator(".ant-segmented-item-selected");
          // 两个控件的颜色过渡起点不同，每次重试都读取当前值。
          await expect.poll(async () => {
            const tabColor = await inventory.evaluate(node => getComputedStyle(node).color);
            return selected.evaluate((node, color) => getComputedStyle(node).color === color, tabColor);
          }).toBe(true);
          await expect(inventory).toHaveCSS("font-weight", "650");
          await expect(selected).toHaveCSS("font-weight", "650");
          await expect.poll(() => options.evaluateAll(items => items.length > 1 && items.every(item => {
            const rect = item.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.height >= 36;
          }))).toBe(true);
        }
      }
    });

    test("业务、客户和经营页签与资金中心一样紧凑，首张卡片紧跟页签", { tag: ["@mock-ui", "@v-business-inventory", "@v-business-orders", "@v-finance-overview", "@v-finance-cashflow", "@v-finance-studio", "@v-finance-deposits", "@v-finance-payroll", "@v-finance-reconciliation", "@v-operations-profit", "@v-customers-profiles"] }, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      async function measure(path: string, selectedTab: string) {
        await page.goto(`/#/${path}`);
        if (path === "operations" || path === "funds") {
          await page.getByRole("tab", { name: selectedTab, exact: true }).click();
        }
        const panel = page.getByRole("tabpanel", { name: selectedTab, exact: true });
        const card = panel.locator(".ant-card").first();
        await expect(card).toBeVisible();
        await expect(page.getByText("正在准备报表…", { exact: true })).toBeHidden();
        return card.evaluate(async (element) => {
          const subnav = element.closest(".report-subtabs")?.querySelector<HTMLElement>(":scope > .ant-tabs-nav");
          const nav = (element.closest(".ui-center-tabs") ?? element.closest(".ant-tabs"))!.querySelector<HTMLElement>(":scope > .ant-tabs-nav")!;
          const [first, second] = nav.querySelectorAll<HTMLElement>(".ant-tabs-tab");
          // 切出总览时，Ant Design 会过渡到常规页签字号。只量过渡结束后的布局。
          await Promise.all(first.getAnimations({ subtree: true })
            .filter(animation => animation instanceof CSSTransition)
            .map(animation => animation.finished.catch(() => undefined)));
          // 经营中心使用带返回键的二级顶栏，按各自顶栏下沿对齐页签与首卡。
          const topbarBottom = element.closest(".main")!.querySelector(".topbar")!.getBoundingClientRect().bottom;
          return {
            visibleTabs: [...nav.querySelectorAll(".ant-tabs-tab")].filter(tab => {
              const box = tab.getBoundingClientRect();
              return box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1;
            }).length,
            fontSize: getComputedStyle(first.querySelector('[role="tab"]')!).fontSize,
            padding: getComputedStyle(first).paddingInline,
            gap: Math.round(second.getBoundingClientRect().left - first.getBoundingClientRect().right),
            tabHeight: first.getBoundingClientRect().height,
            cardGap: (subnav ?? element).getBoundingClientRect().top - nav.getBoundingClientRect().bottom,
            tabsTop: nav.getBoundingClientRect().top - topbarBottom,
            cardTop: (subnav ?? element).getBoundingClientRect().top - topbarBottom,
            subnavGap: subnav ? element.getBoundingClientRect().top - subnav.getBoundingClientRect().bottom : 0,
          };
        });
      }
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        // 共用资金顶栏的页签应贴顶，工作室运营仍使用各中心通用的紧凑间距。
        for (const tab of ["总览", "资金明细", "工资发放", "押金", "对账"]) {
          const top = await measure("funds", tab);
          expect(Math.abs(top.tabsTop - 8), `${tab}页签与顶栏间距`).toBeLessThanOrEqual(1);
          expect(top.tabHeight, `${tab}页签高度`).toBeGreaterThanOrEqual(40);
          expect(Math.abs(top.cardGap - 12), `${tab}首卡间距`).toBeLessThanOrEqual(1);
        }
        const funds = await measure("funds", "工作室运营");
        expect(Math.abs(funds.tabsTop - 8), "顶栏与页签间距").toBeLessThanOrEqual(1);
        for (const [path, tab] of [["business/inventory", "库存中心"], ["customers", "客户档案"], ["operations", "经营损益"]]) {
          const actual = await measure(path, tab);
          expect(Math.abs(actual.tabsTop - funds.tabsTop), `${tab}的页签起点`).toBeLessThanOrEqual(1);
          expect(actual.subnavGap).toBeLessThanOrEqual(16);
          if (tab === "库存中心") {
            // 业务中心使用独立胶囊页签，仍与其他中心共用页签至首卡的间距。
            expect(Math.round(parseFloat(actual.fontSize))).toBe(15);
            expect(actual.tabHeight).toBeGreaterThanOrEqual(40);
            expect(actual.tabHeight).toBeLessThanOrEqual(42);
            expect(Math.abs(actual.cardGap - funds.cardGap)).toBeLessThanOrEqual(1);
          } else {
            if (path === "operations" && viewport.width <= 430) {
              expect(actual.visibleTabs).toBe(5);
              expect([Math.round(parseFloat(actual.fontSize)), actual.padding, actual.gap]).toEqual([13, "0px", 0]);
            } else {
              expect([actual.fontSize, actual.padding, actual.gap], tab).toEqual([funds.fontSize, funds.padding, funds.gap]);
            }
            expect(Math.abs(actual.cardTop - funds.cardTop), `${tab}的首卡起点`).toBeLessThanOrEqual(1);
          }
        }
      }
    });

    test("手机三类新建订单铺满横竖屏，滚动表单时仍可提交或继续编辑", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
      test.slow();
      await page.goto("/");
      const modal = page.locator(".business-registration-modal .ant-modal");
      const body = modal.locator(".ant-modal-body");
      const submit = modal.getByRole("button", { name: "创建订单" });
      const confirm = page.locator(".heijin-fast-confirm");
      for (const entry of ["自营·回收", "提号", "代挂"]) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: new RegExp(entry) }).tap();
        await expect(page.getByRole("navigation", { name: "主导航" })).toBeHidden();
        const account = modal.locator("#game_account");
        const draft = `未提交的${entry}草稿`;
        await waitStableGeometry(modal);
        if (entry !== "代挂") {
          const addExpense = modal.locator(".business-registration-section__header").getByRole("button", { name: /增加支出/ });
          await addExpense.tap();
          const row = modal.locator(".finance-expense-items__row");
          await expect(row).toBeVisible();
          const accountBox = (await account.boundingBox())!;
          const controls = modal.locator(".finance-card-with-expense-action .ant-form-item-control:visible");
          await expect(controls).toHaveCount(4);
          for (const field of await controls.all()) {
            const box = (await field.boundingBox())!;
            expect(Math.abs(box.x - accountBox.x)).toBeLessThanOrEqual(1);
            expect(Math.abs(box.width - accountBox.width)).toBeLessThanOrEqual(1);
          }
          await row.getByRole("button", { name: "删除" }).tap();
          await expect(row).toHaveCount(0);
        }
        await account.tap();
        await account.fill(draft);
        await checkKeyboardArea(page, account, submit, 360, 64);
        await expect(account).toHaveValue(draft);
        if (entry !== "代挂") {
          const customer = entry === "自营·回收";
          const kind = customer ? "客户" : "合作方";
          const picker = modal.locator(customer ? "#customer_id" : "#counterparty_id");
          const name = "手机建单" + kind;
          await picker.tap();
          await picker.fill(name);
          const create = page.getByRole("button", { name: `新建${kind}：${name}` });
          await expect.poll(async () => {
            const rect = await create.boundingBox();
            return !!rect && rect.y >= 64 && rect.y + rect.height <= 424;
          }).toBe(true);
          await create.tap();
          await expect(modal.getByLabel(kind + "名称")).toHaveValue(name);
        }
        await account.focus();
        await page.setViewportSize({ width: 844, height: 390 });
        await checkKeyboardArea(page, account, submit, 212, 18);
        await expect(account).toHaveValue(draft);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => {
          const viewport = window.visualViewport!;
          Reflect.deleteProperty(viewport, "height");
          Reflect.deleteProperty(viewport, "offsetTop");
          viewport.dispatchEvent(new Event("resize"));
        });
        await expect.poll(async () => (await submit.boundingBox())!.y).toBeGreaterThan(700);
        await modal.locator(".ant-modal-close").tap();
        await expect(confirm.getByRole("button", { name: "继续编辑" })).toBeVisible();
        await confirm.getByRole("button", { name: "继续编辑" }).tap();
        await expect(account).toHaveValue(draft);
        for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
          await page.setViewportSize(viewport);
          await waitStableGeometry(modal);
          for (const surface of [modal, modal.locator(".ant-modal-content")]) {
            const rect = (await surface.boundingBox())!;
            const inset = Math.max(Math.abs(rect.x), Math.abs(rect.y),
              Math.abs(rect.x + rect.width - viewport.width), Math.abs(rect.y + rect.height - viewport.height));
            expect(inset, `${entry} ${viewport.width}px 弹窗与视口边缘间距`).toBeLessThanOrEqual(1);
          }
          await expect(account).toHaveValue(draft);
          await expect(submit).toBeInViewport({ ratio: 1 });
          const submitBefore = (await submit.boundingBox())!;
          expect(Math.abs(submitBefore.x - 8)).toBeLessThanOrEqual(1);
          expect(Math.abs(viewport.width - submitBefore.x - submitBefore.width - 8)).toBeLessThanOrEqual(1);
          expect(Math.abs(viewport.height - submitBefore.y - submitBefore.height - 4)).toBeLessThanOrEqual(1);
          await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
          await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
          const last = body.locator(".ant-form-item:visible").last();
          await expect(last).toBeInViewport({ ratio: 0.95 });
          const lastBox = (await last.boundingBox())!;
          expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(submitBefore.y);
          expect((await submit.boundingBox())!.y).toBeCloseTo(submitBefore.y, 0);
        }
        await modal.locator(".ant-modal-close").tap();
        await confirm.getByRole("button", { name: "继续编辑" }).tap();
        await expect(account).toHaveValue(draft);
        await modal.locator(".ant-modal-close").tap();
        await confirm.getByRole("button", { name: /放\s*弃/ }).tap();
        await expect(modal).toBeHidden();
        await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
      }
    });

    test("手机工作台抽屉横竖屏标题与关闭按钮互不遮挡，正文保留间距", { tag: ["@mock-ui", "@v-workbench-overview"] }, async ({ page }) => {
      await page.goto("/#/workbench");
      await page.getByRole("button", { name: "自定义工作台" }).tap();
      const drawer = page.getByRole("dialog", { name: "自定义工作台" });
      const close = drawer.locator(".ant-drawer-close");
      for (const viewport of [{ width: 320, height: 640 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await waitStableGeometry(drawer);
        await expect(close).toHaveCSS("width", "44px");
        await expect(close).toHaveCSS("height", "44px");
        await expect(drawer.locator(".ant-drawer-body")).toHaveCSS("padding-left", "12px");
        const button = (await close.boundingBox())!;
        const title = (await drawer.locator(".ant-drawer-title").boundingBox())!;
        expect(title.x).toBeGreaterThanOrEqual(button.x + button.width - 1);
        await close.tap({ trial: true });
      }
      await close.tap();
      await expect(drawer).toBeHidden();
    });

    test("客户建档的底部长按钮在手机横竖屏均可直接提交校验", { tag: ["@mock-ui", "@v-customers-profiles"] }, async ({ page, browserName }) => {
      await page.goto("/#/customers");
      await page.getByRole("tabpanel", { name: "客户档案" }).getByRole("button", { name: "新建", exact: true }).tap();
      const modal = page.getByRole("dialog", { name: "新建客户" });
      const submit = modal.getByRole("button", { name: "建档" });
      const body = modal.locator(".ant-modal-body");
      const scrollToEnd = () => body.evaluate(node => { node.scrollTop = node.scrollHeight; });
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await waitStableGeometry(modal);
        await expect(page.getByRole("navigation", { name: "主导航" })).toBeHidden();
        await expect(submit).toBeEnabled();
        await expect(modal.locator(".ant-modal-footer")).toHaveCount(0);
        await scrollToEnd();
        await expect(submit).toBeInViewport({ ratio: 1 });
        const note = (await modal.getByLabel("客户备注").boundingBox())!;
        const action = (await submit.boundingBox())!;
        expect(action.y - note.y - note.height).toBeCloseTo(12, 0);
        expect(action.width).toBeGreaterThanOrEqual(viewport.width - 44);
        await submit.tap({ trial: true });
      }
      // 记录无刘海时的卡片间距，确认横屏只额外避让一次安全区。
      const margins = () => submit.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return { left: Math.round(rect.left), right: Math.round(innerWidth - rect.right), bottom: Math.round(innerHeight - rect.bottom) };
      });
      await scrollToEnd();
      const base = await margins();
      const insets = browserName === "chromium" ? { left: 44, right: 32, bottom: 21 } : null;
      if (insets) {
        const session = await page.context().newCDPSession(page);
        await session.send("Emulation.setSafeAreaInsetsOverride", { insets });
      }
      const close = modal.locator(".ant-modal-close");
      await expect(close).toHaveCSS("width", "44px");
      await expect(close).toHaveCSS("height", "44px");
      await expect.poll(() => close.evaluate(node => innerWidth - node.getBoundingClientRect().right)).toBeGreaterThanOrEqual(insets?.right ?? 0);
      await expect.poll(async () => { await scrollToEnd(); return margins(); }).toEqual(insets ? {
        left: base.left + insets.left, right: base.right + insets.right, bottom: base.bottom + insets.bottom - 4,
      } : base);
      const toggle = modal.locator(".h5-form-card-toggle").first();
      await toggle.tap();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await submit.tap();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(modal.locator(".ant-form-item-has-error").first()).toBeVisible();
      await modal.locator(".ant-modal-close").tap();
      await expect(modal).toBeHidden();
      await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
    });

    test("窄屏可从日历跨月设置两张损益报表的周期", { tag: ["@mock-ui", "@v-operations-profit", "@v-operations-overview"] }, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto("/#/operations");
      await page.getByRole("tab", { name: "经营总览" }).click();
      await page.getByRole("tab", { name: "经营损益" }).click();
      const panel = page.getByRole("tabpanel", { name: "经营损益" });
      await panel.getByRole("button", { name: "全部", exact: true }).click();
      await expect(panel.getByPlaceholder("开始日期")).toHaveCount(0);
      await panel.getByRole("button", { name: /^筛选/ }).tap();
      await panel.getByPlaceholder("开始日期").tap();
      const popup = page.locator(".compact-date-range-picker:visible");
      const months = popup.locator(".ant-picker-date-panel");
      await expect(months).toHaveCount(2);
      await expect(popup.locator(".ant-picker-panel-container")).toBeInViewport({ ratio: 0.99 });
      await expect.poll(() => months.evaluateAll((nodes) => nodes.every((node) => {
        const rect = node.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= window.innerWidth;
      }))).toBe(true);
      const day = (index: number) => months.nth(index).locator("td.ant-picker-cell-in-view").nth(2);
      const from = (await day(0).getAttribute("title"))!;
      const to = (await day(1).getAttribute("title"))!;
      await day(0).tap();
      const monthlyQuery = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname.endsWith("/reports/monthly-pnl") && url.searchParams.get("from") === from && url.searchParams.get("to") === to;
      });
      await popup.locator(`td.ant-picker-cell-in-view[title="${to}"]`).tap();
      await monthlyQuery;
      await expect(panel.getByPlaceholder("结束日期")).toHaveValue(to);
      const businessQuery = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname.endsWith("/reports/business-pnl") && url.searchParams.get("from") === from && url.searchParams.get("to") === to;
      });
      await page.getByRole("tab", { name: "业务分析" }).tap();
      await businessQuery;
      const business = page.getByRole("tabpanel", { name: "业务分析" });
      await business.getByRole("button", { name: /^筛选/ }).tap();
      await expect(business.getByPlaceholder("结束日期")).toHaveValue(to);
    });

    test("手机经营四组报表切换后日期和金额完整，分润明细可展开", { tag: ["@mock-ui", "@v-operations-profit", "@v-operations-commission", "@v-operations-overview"] }, async ({ page }) => {
      const profit = "-9876543.21";
      await page.route("**/api/reports/analysis?*dimension=efficiency*", route => route.fulfill({ json: [{
        key: "HS", name: "HS", count: 1, cost: "9876543.21", income: "0.00", profit,
        average: profit, losses: 1, rate: "-100.00", days: "12.00",
      }] }));
      const ranking = ["甲", "乙", "丙", "长姓名测试人员丁"].map((name, index) => {
        const amount = (400 - index * 100).toFixed(2);
        return { key: String(index + 1), name, count: 1, income: amount, cost: "0.00", profit: amount,
          average: amount, losses: 0, rate: "100.00" };
      });
      await page.route("**/api/reports/analysis?*dimension=ranking*", route => route.fulfill({ json: ranking }));
      const person = { user_id: 1, user_name: "长姓名测试人员甲", order_count: 1, profit_base: profit };
      await page.route("**/api/reports/commission?*", route => {
        const params = new URL(route.request().url()).searchParams;
        const order = { order_id: 875, order_no: "HS0875", profit_base: profit,
          inventory_date: params.get("from"), outbound_date: params.get("to") };
        return route.fulfill({ json: {
          total: { order_count: 2, profit_base: profit }, people_summary: [person], pending_order_count: 1,
          order_groups: [
            { ...order, orders: [{ ...order, ...person, rate: "100.00" }] },
            { ...order, order_id: 876, order_no: "HS0876", needs_adjustment: true, profit_base: null, orders: [] },
          ],
        } });
      });
      await page.goto("/#/operations");
      await page.getByRole("button", { name: /^筛选/ }).tap();
      await page.getByRole("button", { name: "上期", exact: true }).tap();
      for (const [group, tab] of [
        ["经营总览", "经营损益"], ["业务分析", "业务类型"], ["资金与库存", "资金效率"],
        ["人员业绩", "业绩排行榜"], ["人员业绩", "分润对账"],
      ]) {
        await page.getByRole("tab", { name: group, exact: true }).tap();
        await page.getByRole("tab", { name: tab, exact: true }).tap();
        const panel = page.getByRole("tabpanel", { name: tab, exact: true });
        await panel.getByRole("button", { name: /^筛选/ }).tap();
        await expect(panel.getByRole("button", { name: "上期", exact: true })).toHaveAttribute("aria-pressed", "true");
        const amounts = panel.locator(".ui-stat .ui-money, .h5-record__summary .ui-money");
        await expect(amounts.first()).toHaveText(/\d\.\d{2}$/);
        if (tab === "资金效率" || tab === "分润对账") await expect(amounts.filter({ hasText: "-9,876,543.21" }).first()).toBeVisible();
        const dates = panel.getByPlaceholder(/^(开始|结束)日期$/);
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await expect.poll(() => dates.evaluateAll(inputs => inputs.length === 2 && inputs.every(input =>
            /^\d{4}-\d{2}-\d{2}$/.test((input as HTMLInputElement).value)
            && input.clientWidth > 0 && input.scrollWidth <= input.clientWidth + 1)), { message: `${tab} ${width}px 日期` }).toBe(true);
          if (tab === "业绩排行榜") {
            const ranks = panel.locator(".analysis-rank");
            await expect(ranks).toHaveText(["1", "2", "3", "4"]);
            await expect.poll(() => ranks.evaluateAll(nodes => nodes.every(node => {
              const box = node.getBoundingClientRect();
              return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth + 1
                && node.scrollWidth <= node.clientWidth + 1;
            })), { message: `${width}px 名次完整显示` }).toBe(true);
          }
          if (tab === "分润对账") {
            const pending = panel.getByRole("button", { name: "HS0876（待调整）" });
            await expect(pending).toHaveText("HS0876");
            await expect(panel.locator(".commission-records").getByText("待调整", { exact: true })).toBeVisible();
            const order = panel.locator(".commission-records .h5-record").filter({ hasText: "HS0875" });
            const toggle = order.getByRole("button", { name: "展开详情" });
            await expect(toggle).toHaveAttribute("aria-expanded", "false");
            await order.getByText("分润合计", { exact: true }).tap();
            await expect(toggle).toHaveAttribute("aria-expanded", "false");
            await toggle.tap();
            await expect(order.getByRole("button", { name: "收起详情" })).toHaveAttribute("aria-expanded", "true");
            await expect(panel.getByText("100.00%", { exact: true })).toBeVisible();
            const detail = order.locator(".h5-detail-panel");
            const headings = detail.locator(".h5-record__summary dt");
            await expect(headings).toHaveText(["分润人员", "分润金额", "分润比例"]);
            await expect.poll(() => detail.evaluate(node => {
              const box = node.getBoundingClientRect();
              const cells = Array.from(node.querySelectorAll(".h5-record__summary dt, .h5-record__summary dd"), cell => cell.getBoundingClientRect());
              return cells.length === 6 && cells.every(cell => cell.left >= box.left - 1 && cell.right <= box.right + 1)
                && cells.filter((_, i) => i % 2 === 0).every(cell => Math.abs(cell.top - cells[0].top) <= 1);
            }), { message: `${width}px 分润明细三列对齐且内容完整` }).toBe(true);
          }
          await expect.poll(() => amounts.evaluateAll(nodes => nodes.length > 0 && nodes.every(node => {
            const box = node.closest(".ui-stat, [data-field-key]")!.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(node);
            return Array.from(text.getClientRects()).every(r => r.left >= box.left - 1 && r.right <= box.right + 1);
          })), { message: `${tab} ${width}px 金额` }).toBe(true);
          if (tab === "分润对账") await panel.getByRole("button", { name: "收起详情" }).tap();
        }
      }
    });

    test("手机损益报表可以切换月度时序并在各自筛选中导出", { tag: ["@mock-ui", "@v-operations-profit", "@v-operations-overview"] }, async ({ page }) => {
      await page.goto("/#/operations");
      await page.getByRole("tab", { name: "经营总览" }).click();
      await page.getByRole("tab", { name: "经营损益" }).click();
      let panel = page.getByRole("tabpanel", { name: "经营损益" });
      const monthly = panel.locator(".ant-card").filter({ hasText: "月度经营损益" });
      await expect(panel.getByPlaceholder("开始日期")).toHaveCount(0);
      await page.route(/\/reports\/(monthly-pnl|business-pnl)\/export\.csv(?:\?|$)/, route =>
        route.fulfill({ contentType: "text/csv", body: "期间,利润\n2026-10,100.00" }));
      const monthlyFilters = monthly.getByRole("button", { name: "筛选", exact: true });
      await monthlyFilters.click();
      const oldest = monthly.getByRole("button", { name: "最旧在前" });
      await oldest.click();
      await expect(oldest).toHaveAttribute("aria-pressed", "true");
      await monthlyFilters.click();
      for (const report of ["monthly-pnl", "business-pnl"] as const) {
        if (report === "business-pnl") {
          await page.getByRole("tab", { name: "业务分析" }).tap();
          panel = page.getByRole("tabpanel", { name: "业务分析" });
        }
        const card = panel.locator(".ant-card").filter({ hasText: report === "monthly-pnl" ? "月度经营损益" : "业务级损益" });
        const button = card.getByRole("button", { name: /导出/ });
        const filters = card.getByRole("button", { name: /^筛选/ });
        await expectStatsAbove(card);
        await expect(filters).toHaveAttribute("aria-expanded", "false");
        await expect(button).toBeHidden();
        await filters.tap();
        if (report === "monthly-pnl") await expect(oldest).toHaveAttribute("aria-pressed", "true");
        await expect(button).toHaveCount(1);
        await expect(card.locator(".ui-filter-bar").getByRole("button", { name: /导出/ })).toBeVisible();
        const [request, file] = await Promise.all([
          page.waitForRequest((req) => new URL(req.url()).pathname.endsWith(`/${report}/export.csv`)),
          page.waitForEvent("download"),
          button.click(),
        ]);
        const args = new URL(request.url()).searchParams;
        const from = await panel.getByPlaceholder("开始日期").inputValue();
        const to = await panel.getByPlaceholder("结束日期").inputValue();
        expect(args.get("from")).toBe(from);
        expect(args.get("to")).toBe(to);
        expect(args.get("sort_desc")).toBe(report === "monthly-pnl" ? "false" : null);
        const title = report === "monthly-pnl" ? "月度经营损益" : "业务级损益";
        expect(file.suggestedFilename()).toBe(`${title}-${from}至${to}.csv`);
        expect(await file.failure()).toBeNull();
        await filters.tap();
        await expect(button).toBeHidden();
      }
    });

    async function expectStatsAbove(panel: Locator, selector = "table") {
      const stats = panel.locator(".ui-stat-row").first();
      const next = panel.locator(selector).first();
      await expect(stats).toBeVisible();
      await expect(next).toBeVisible();
      await expect.poll(async () => {
        const [statsBox, nextBox] = await Promise.all([stats.boundingBox(), next.boundingBox()]);
        return Boolean(statsBox && nextBox && statsBox.y + statsBox.height <= nextBox.y + 1);
      }).toBe(true);
    }

    test("手机从订单利润打开详情，完整查看账号并滚动到末尾后关闭", { tag: ["@mock-ui", "@v-business-orders", "@v-operations-profit"] }, async ({ page }) => {
      const gameAccount = "mobile-order-account-123456789012345678901234567890";
      const platform = "跨平台寄售渠道验收长名称";
      const total = { income: "100.00", cost: "80.00", rebate: "0.00", net_profit: "20.00" };
      await page.route("**/api/reports/order-profit?*", (route) => route.fulfill({ json: {
        total, count: 1, items: [{ order_id: 875, order_no: "HS0875", order_type: "HS", status: "COMPLETED", ...total }],
      } }));
      await page.route("**/api/orders/875/execution-detail?*", (route) => route.fulfill({ json: {
        account: { id: 875, source_order_id: 875, game_account: gameAccount, camp_account: "营地验收账号" },
        orders: [{ order_id: 875, order_no: "HS0875", order_type: "HS", active_consignments: [], events: [{
          id: 876, event_type: "OPERATE", operation_type: "CONSIGNMENT", occurred_at: "2026-10-17T10:05:00",
          operator: "种子用户一号", form_extra: { consignment_platforms: [platform], consignment_price: "1222.00" },
        }, {
          id: 877, event_type: "OPERATE", operation_type: "UNLIST", occurred_at: "2026-10-17T10:06:00",
          operator: "种子用户一号", form_extra: { platform_unlist_scope: "SYSTEM" },
        }] }],
        detail_view: {
          operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [],
          execution_rows: [{
            key: "876", order_id: 875, event_id: 876, category: "OPERATING", action: "上架平台",
            platform, occurred_at: "2026-10-17T10:05:00", operator: "种子用户一号", note: "寄售上架",
          }],
        },
      } }));
      await page.route("**/api/orders/875/cashflow-details?*", (route) => route.fulfill({
        json: {
          items: [{ id: 878, kind: "MANUAL", flow_no: "ZC00878", direction: "OUT", amount: "80.00", rebate_id: null,
            note: "核对寄售费用", created_at: "2026-10-17T10:05:00", operator_user_ids: [1], operator: "种子用户一号" }],
          summary: { count_in: 0, count_out: 1, total_in: "0.00", total_out: "80.00" },
        },
      }));
      await page.goto("/#/operations");
      await page.getByRole("tab", { name: "业务分析" }).tap();
      await page.getByRole("tab", { name: "订单利润" }).tap();
      const order = page.getByRole("button", { name: "HS0875" });
      for (const viewport of [{ width: 320, height: 680 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await order.tap();
        const dialog = page.getByRole("dialog", { name: "订单详情" });
        const account = dialog.getByText(gameAccount, { exact: true }).first();
        await expect(account).toBeVisible();
        await expect.poll(() => account.evaluate((node) => {
          const section = node.parentElement!;
          return section.scrollWidth <= section.clientWidth + 1;
        })).toBe(true);
        await dialog.getByRole("button", { name: "复制游戏账号 / 产品" }).tap({ trial: true });
        const operations = dialog.getByRole("table", { name: "运营信息" });
        const finance = dialog.getByRole("table", { name: "资金明细表" });
        const execution = dialog.getByRole("table", { name: "操作明细" });
        const listing = operations.getByRole("row").filter({ hasText: platform });
        const readCellStyle = (cell: Element) => {
          const style = getComputedStyle(cell);
          return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.padding];
        };
        const executionRow = execution.getByRole("row").filter({ hasText: "寄售上架" });
        expect(await operations.getByRole("columnheader", { name: "动作", exact: true }).evaluate(readCellStyle))
          .toEqual(await execution.getByRole("columnheader", { name: "动作", exact: true }).evaluate(readCellStyle));
        expect(await listing.getByRole("cell", { name: "上架平台", exact: true }).evaluate(readCellStyle))
          .toEqual(await executionRow.getByRole("cell", { name: "上架平台", exact: true }).evaluate(readCellStyle));
        const unlistAction = operations.getByRole("cell", { name: "本系统下架", exact: true });
        await expect(unlistAction).toHaveCSS("white-space", "nowrap");
        await expect(executionRow.getByRole("cell", { name: "账号运营", exact: true })).toHaveCSS("white-space", "nowrap");
        expect(await unlistAction.evaluate((cell) => cell.scrollWidth)).toBeLessThanOrEqual(await unlistAction.evaluate((cell) => cell.clientWidth));
        await expect(listing.getByRole("cell", { name: "2026-10-17 10:05" })).toBeVisible();
        await expect(executionRow.getByRole("cell", { name: "2026-10-17 10:05" })).toBeVisible();
        await expect(listing.getByRole("cell", { name: "种子用户一号" })).toBeVisible();
        await expect.poll(() => listing.getByRole("cell").evaluateAll(cells =>
          cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1),
        ), { message: "长平台名称和操作人可以在各自列内换行" }).toBe(true);
        await expect(finance.getByRole("button", { name: "编辑", exact: true })).toBeEnabled();
        for (const [table, columns] of [
          [operations, ["动作", "内容", "时间", "操作人"]],
          [finance, ["收支", "金额", "资金账户", "创建时间", "操作人", "收支备注", "操作"]],
          [execution, ["操作分类", "动作", "平台", "动作时间", "操作人", "金额", "备注"]],
        ] as const) {
          await checkDetailTable(table, columns, viewport.width);
        }
        const body = dialog.locator(".ant-modal-body");
        await expect(body).toBeInViewport({ ratio: 1 });
        await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
        await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
        const close = dialog.getByRole("button", { name: /close|关闭/i });
        await expect(close).toHaveCSS("width", "44px");
        await expect(close).toHaveCSS("height", "44px");
        await expect(close).toBeInViewport({ ratio: 1 });
        await close.tap();
        await expect(dialog).toBeHidden();
      }
    });

    test("手机数据卡每行两张，长金额保留在卡片内", { tag: ["@mock-ui", "@v-operations-overview"] }, async ({ page }) => {
      await page.route("**/api/reports/data-center*", (route) => route.fulfill({ json: {
        order_count: 10, active_order_count: 2, recognized_income: "9876543212345.67", sold_cost: "100.00",
        recognized_expense: "125.00", net_profit: "9876543212220.67", operating_profit: "9876543212220.67",
        account_sale_profit: "37500.00", studio_cost: "6380.00", studio_other_income: "1300.00", profit: "32420.00",
      } }));
      await page.goto("/#/operations");
      await page.getByRole("tab", { name: "经营总览", exact: true }).click();
      const panel = page.getByRole("tabpanel", { name: "经营总览" });
      const amount = panel.locator(".ui-stat").filter({ hasText: "核算收入" }).locator(".ui-money");
      const net = panel.getByText("9,876,543,212,220.67", { exact: true }).first();
      const breakdown = panel.getByRole("region", { name: "利润构成" });
      const total = breakdown.getByText("37,500.00", { exact: true });
      const studioExpense = breakdown.getByText("6,380.00", { exact: true });
      await expect(amount).toContainText("345.67");
      await expect(net).toBeVisible();
      await expect(panel.getByRole("button", { name: /^(订单利润|经营损益|分润对账)$/ })).toHaveCount(0);
      for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await expect.poll(async () => {
          const [profit, expense] = await Promise.all([total.boundingBox(), studioExpense.boundingBox()]);
          return profit && expense ? Math.abs(profit.x - expense.x) : Infinity;
        }, { message: "订单利润与工作室支出的金额左侧对齐" }).toBeLessThanOrEqual(1);
        await expect.poll(() => net.evaluate(node => {
          const box = node.parentElement!.getBoundingClientRect();
          const flows = node.closest("section")!.querySelector(".ui-stat-row")!.getBoundingClientRect();
          return box.bottom <= flows.top && node.scrollWidth <= box.width + 1
            && node.getBoundingClientRect().height <= parseFloat(getComputedStyle(node).lineHeight) + 1;
        })).toBe(true);
        for (const selector of [".ui-entry-row", ".ui-stat-row"]) {
          const cards = panel.locator(selector).locator(":scope > *");
          await expect.poll(() => cards.evaluateAll((nodes) => {
            const top = nodes[0].getBoundingClientRect().top;
            return nodes.filter((node) => node.getBoundingClientRect().top === top).length;
          })).toBe(2);
        }
        expect(await amount.evaluate((node) => {
          const card = node.closest(".ui-stat")!.getBoundingClientRect();
          return Array.from(node.getClientRects()).every((rect) => rect.left >= card.left && rect.right <= card.right);
        })).toBe(true);
      }
    });

    test("手机对账状态与纵排操作之间保留间距", { tag: ["@mock-ui", "@v-finance-overview", "@v-finance-reconciliation"] }, async ({ page }) => {
      const pool = { pool_id: 1, pool_name: "运营账户" };
      const dates = { start: "2026-12-01", end: "2026-12-31", as_of: "2026-12-04" };
      const amounts = { opening: "120.00", inflow: "0.00", outflow: "0.00",
        transfer_in: "0.00", transfer_out: "20.00", adjustment: "0.00" };
      await page.route(/\/api\/finance\/overview(?:\?|$)/, route => route.fulfill({ json: {
        available: "100.00", deposit_held: "0.00", in_transit_cost: "0.00", total_funds: "100.00",
        installment_occupied: "0.00",
        open_count: 2, open_difference: "35.00", period: { ...dates, ...amounts, net: "0.00" },
        items: [{ ...pool, pool_code: "ZJ01", pool_type: "BANK", status: "ACTIVE", is_default: true, note: null,
          income: "120.00", expense: "20.00", transfer_in: "0.00", transfer_out: "20.00",
          cash_balance: "100.00", available: "100.00", deposit_held: "0.00" }],
      } }));
      // 即使账内差额为零，存在异常划转仍要提示核查。
      await page.route(/\/api\/reconciliations\/internal-check(?:\?|$)/, route => route.fulfill({ json: {
        ...dates,
        items: [
          { ...pool, ...amounts, calculated_balance: "100.00", system_balance: "100.00", difference: "0.00",
            flow_count: 1, matched: false, invalid_transfer_flows: ["ZC00041"] },
          { ...amounts, pool_id: 2, pool_name: "投资款荷包", opening: "123476.78",
            calculated_balance: "123456.78", system_balance: "123456.78", difference: "0.00",
            flow_count: 380, matched: true, invalid_transfer_flows: [] },
          { ...amounts, pool_id: 3, pool_name: "业务周转账户", opening: "1234567890123476.78",
            calculated_balance: "1234567890123456.78", system_balance: "1234567890123456.78", difference: "0.00",
            flow_count: 15431, matched: true, invalid_transfer_flows: [] },
        ],
      } }));
      await page.route(/\/api\/reconciliations\/page(?:\?|$)/, (route) => route.fulfill({ json: {
        total: 4, limit: 10, offset: 0, open_difference: "20.00", totals: { open: 1, matched: 1, resolved: 1, calibrated: 1 }, items: [
          { id: 1, pool_id: 1, reconciled_on: "2026-12-04", system_balance: "100.00", statement_balance: "80.00",
            difference: "-20.00", status: "OPEN", account_label: "原账户名称含长文本", operator: "小林",
            operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1], occurred_at: "2026-12-04T09:30:00" }] },
          { id: 2, pool_id: 1, reconciled_on: "2026-12-03", system_balance: "80.00", statement_balance: "90.00", difference: "10.00", status: "RESOLVED" },
          { id: 3, pool_id: 1, reconciled_on: "2026-12-02", system_balance: "80.00", statement_balance: "80.00",
            difference: "0.00", status: "RESOLVED", auto_matched: true },
          { id: 4, pool_id: 1, reconciled_on: "2026-12-01", system_balance: "80.00", statement_balance: "90.00",
            difference: "10.00", status: "RESOLVED", adjust_balance: true, effective_balance: "85.00", effective_difference: "5.00",
            corrections: [{ id: 11, statement_balance: "85.00", operator: "小林", created_at: "2026-12-02T12:30:00", reason: "复核后更正" }] },
        ],
      } }));
      await page.goto("/#/funds");
      await page.getByRole("tab", { name: "对账", exact: true }).click();
      const panel = page.getByRole("tabpanel", { name: "对账", exact: true });
      const check = panel.locator(".account-check-panel");
      const account = check.locator(".h5-record-collapse .ant-collapse-header").filter({ hasText: pool.pool_name });
      await expect(account).toContainText("需核查");
      await account.tap();
      await expect(check.getByText(/ZC00041/)).toBeVisible();
      await account.tap();
      await expect(check.getByText(/ZC00041/)).toBeHidden();
      const list = panel.locator(".h5-reconciliation-list");
      await expect(list.locator(".h5-finance-heading")).toContainText(/4\s*笔/);
      await expect(panel.getByLabel("当前范围未核销摘要")).toContainText(/未核销\s*1\s*笔.*逐笔差额绝对值合计\s*¥20\.00/);
      const records = list.locator(".h5-record");
      const open = records.filter({ hasText: "2026-12-04" });
      const summary = records.locator(".h5-record__summary");
      await expect(summary.locator('[data-field-key="status"] dd')).toHaveText(["未核销", "已核销", "已对平", "已校准"]);
      await expect(summary.locator('[data-field-key="difference"] dd')).toHaveText(["-¥20.00", "¥10.00", "¥0.00", "¥5.00"]);
      await expect(open.locator('[data-field-key="pool"] dd')).toContainText(/运营账户.*原账户/);
      const actions = list.getByRole("button", { name: /^(转为校准|核\s*销|更正余额)$/ });
      for (const viewport of [{ width: 320, height: 640 }, { width: 360, height: 780 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await expect(actions).toHaveCount(0);
        await expect.poll(() => check.locator(".h5-check-summary").evaluateAll(rows => rows.length === 3 && rows.every(row => {
          const balance = row.querySelector(".ui-money")!;
          const count = row.querySelector(".h5-check-count")!;
          return balance.getClientRects().length === 1 && count.getBoundingClientRect().height <= parseFloat(getComputedStyle(count).lineHeight) + 2
            && row.scrollWidth <= row.clientWidth + 1;
        })), { message: "余额小数位与流水笔数单位不折行，长金额不溢出" }).toBe(true);
        await expect.poll(() => records.evaluateAll(rows => {
          const tags = rows.map(row => row.querySelector(".ui-status-tag")!.getBoundingClientRect());
          return tags.length === 4 && rows.every((row, i) => {
            const bounds = row.getBoundingClientRect();
            const summary = row.querySelector(".h5-record__summary")!.getBoundingClientRect();
            if (summary.top < bounds.top - 1 || summary.bottom > bounds.bottom + 1) return false;
            const arrow = row.querySelector(".h5-record__toggle")!.getBoundingClientRect();
            const amount = row.querySelector('[data-field-key="difference"]')!;
            const text = document.createRange();
            text.selectNodeContents(amount.querySelector("dt")!);
            const label = text.getBoundingClientRect();
            text.selectNodeContents(amount.querySelector("dd")!);
            const value = text.getBoundingClientRect();
            return Math.abs(tags[i].right - tags[0].right) <= 1 && Math.abs(arrow.left - tags[i].right - 8) <= 1
              && label.top >= tags[i].bottom - 1
              && value.top < label.bottom && label.top < value.bottom && Math.abs(value.left - label.right - 4) <= 1;
          });
        }), { message: "对账状态对齐并避开展开按钮，差异金额紧跟标签" }).toBe(true);
        const toggle = open.getByRole("button", { name: "展开详情" });
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await toggle.tap();
        const details = open.locator(".h5-detail-panel");
        await expect(details.locator('[data-field-key="system_balance"]')).toContainText("100.00");
        await expect.poll(() => open.evaluate(row => {
          const table = row.closest(".ant-table-content")!;
          return table.scrollLeft === 0 && table.scrollWidth <= table.clientWidth + 1;
        }), { message: "展开时保留账户名和日期，不横滚到操作列" }).toBe(true);
        await expect(details.locator('[data-field-key="statement_balance"]')).toContainText("80.00");
        await expect(details.locator('[data-field-key="operator"]')).toContainText("小林");
        await expect(details.getByRole("table", { name: "动作明细" })).toContainText("创建");
        await expect(actions).toHaveCount(2);
        for (const name of ["转为校准", /^核\s*销$/]) {
          const action = details.getByRole("button", { name });
          await expect(action).toBeEnabled();
          await action.tap({ trial: true });
        }
        await open.getByRole("button", { name: "收起详情" }).tap();
        await expect(actions).toHaveCount(0);
      }
      for (const status of ["已核销", "已对平"]) {
        const closed = records.filter({ hasText: status });
        await closed.getByRole("button", { name: "展开详情" }).tap();
        await expect(closed.getByText("账面余额", { exact: true })).toBeVisible();
        await expect(actions).toHaveCount(0);
        await closed.getByRole("button", { name: "收起详情" }).tap();
      }
      const calibrated = records.filter({ hasText: "已校准" });
      await calibrated.getByRole("button", { name: "展开详情" }).tap();
      await expect(actions).toHaveCount(1);
      await expect(calibrated.getByRole("button", { name: "更正余额" })).toBeEnabled();
      await expect(calibrated.locator('[data-field-key="statement_balance"] .ui-money').first()).toContainText("85.00");
      await calibrated.getByText(/更正记录/).tap();
      await expect(calibrated.getByText(/复核后更正/)).toBeVisible();
    });

    test("手机资金和经营记录的金额与日期紧跟标签", { tag: ["@mock-ui", "@v-finance-overview", "@v-finance-cashflow", "@v-operations-profit"] }, async ({ page }) => {
      await page.clock.setFixedTime(new Date(2026, 11, 16, 12));
      const amounts = { income: "9876543.21", cost: "0.00", net_profit: "9876543.21", rebate: "0.00" };
      await page.route(/\/api\/cashflows(?:\?|$)/, (route) => route.fulfill({ json: {
        total: 2, total_in: amounts.income, total_out: "1200.00", items: [{
          id: 2, flow_no: "ZC00126", order_id: 2, order_no: "HS0065", pool_id: 1,
          amount: "1200.00", direction: "OUT", category: "BUY", occurred_on: "2026-12-16",
          ledger_type: "BUSINESS", accounting_attribute: "SELF_DIRECT_COST", source: "ORDER",
          operator: "何一", note: "王者荣耀账号回收", occurred_at: "2026-12-16T10:28:00",
        }, {
          id: 1, flow_no: "SR00531", order_id: 1, order_no: "HS0001", pool_id: 1,
          amount: amounts.income, direction: "IN", category: "SELL", occurred_on: "2026-12-16", ledger_type: "BUSINESS",
        }],
      } }));
      await page.route(/\/api\/reports\/order-profit(?:\?|$)/, (route) => route.fulfill({ json: {
        count: 1, total: amounts, items: [{
          ...amounts, order_id: 1, order_no: "HS0001", order_type: "HS", status: "COMPLETED", sale_date: "2026-12-04",
        }],
      } }));
      const expectCompactFields = async (list: Locator, keys: string[], stacked = false) => {
        for (const key of keys) {
          const group = stacked ? ".h5-record__fields:not(.h5-record__summary)" : ".h5-record__summary";
          const field = list.locator(`${group} > [data-field-key="${key}"]`).first();
          await expect(field).toBeVisible();
          await expect.poll(() => field.evaluate((node, vertical) => {
            const label = node.querySelector("dt")!;
            const value = node.querySelector("dd")!.getBoundingClientRect();
            const labelBounds = label.getBoundingClientRect();
            const column = node.getBoundingClientRect();
            const gap = vertical ? value.top - labelBounds.bottom
              : getComputedStyle(label).position === "absolute" ? 0 : value.left - labelBounds.right;
            const horizontal = value.width > 0 && gap >= -1 && gap <= 8 && value.right <= column.right + 1;
            const wrapped = value.width > 0 && value.top >= labelBounds.bottom - 1 && value.top - labelBounds.bottom <= 8
              && Math.abs(value.left - labelBounds.left) <= 1 && value.right <= column.right + 1;
            const ok = vertical ? wrapped : horizontal || wrapped;
            return ok ? "ok" : JSON.stringify({ gap, value: value.toJSON(), label: labelBounds.toJSON(),
              column: column.toJSON(), position: getComputedStyle(label).position });
          }, stacked), { message: `${key} 的金额或日期紧跟字段标签` }).toBe("ok");
        }
      };
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/funds");
        await page.getByRole("tab", { name: "总览", exact: true }).click();
        const accounts = page.locator(".finance-overview-records");
        const firstAccount = accounts.locator(".h5-record").first();
        await firstAccount.getByRole("button", { name: "更多字段" }).tap();
        await expectCompactFields(firstAccount, ["available"]);
        await expectCompactFields(firstAccount, ["deposit_held", "income", "expense"], true);
        await firstAccount.getByRole("button", { name: "收起字段" }).tap();
        const account = accounts.locator(".h5-record__summary").first();
        const status = account.locator('[data-field-key="status"] dd');
        await expect(status).toBeVisible();
        await expect.poll(async () => {
          const [row, badge] = await Promise.all([account.boundingBox(), status.boundingBox()]);
          return row && badge ? Math.abs(row.y + row.height / 2 - badge.y - badge.height / 2) : Infinity;
        }).toBeLessThanOrEqual(1);
        await page.getByRole("tab", { name: "资金明细", exact: true }).click();
        const cashflow = page.getByRole("tabpanel", { name: "资金明细", exact: true });
        await expect(cashflow.locator(".ui-stat__label")).toHaveText(["总收入", "总支出"]);
        await expect(cashflow.locator(".ui-stat__value")).toHaveText([/9,876,543\.21/, /1,200\.00/]);
        await expect.poll(() => cashflow.locator(".ui-stat__value .ui-money").evaluateAll(nodes =>
          nodes.map(node => node.getClientRects().length)), { message: "收支汇总金额各占一行" }).toEqual([1, 1]);
        await expect(cashflow.getByText(/2\s*笔/).first()).toBeVisible();
        const rowFor = (order: string) => cashflow.getByRole("row").filter({ has: page.getByRole("link", { name: order }) });
        for (const [order, category, amount, tone] of [
          ["HS0065", "买入支出", /[-−]¥1,200\.00/, "green"], ["HS0001", "售出收入", /\+¥9,876,543\.21/, "red"],
        ] as const) {
          const row = rowFor(order);
          await expect(row.getByRole("button", { name: "展开详情" })).toHaveAttribute("aria-expanded", "false");
          await expect(row.locator('[data-field-key="category"] dd')).toHaveText(category);
          await expect(row.locator('[data-field-key="amount"] dd')).toHaveText(amount);
          await expect.poll(() => row.locator('[data-field-key="amount"] .ui-money').evaluate(node => {
            const [r, g, b] = getComputedStyle(node).color.match(/\d+/g)!.map(Number);
            return r > Math.max(g, b) ? "red" : g > Math.max(r, b) ? "green" : "other";
          })).toBe(tone);
          await expect(row.locator('[data-field-key="occurred_on"] dd')).toHaveText("12月16日");
          // 量实际文字边缘，确保资金账户所在行的日期与上一行的收支金额右对齐。
          await expect.poll(() => row.evaluate(node => {
            const textBox = (key: string) => {
              const range = document.createRange();
              range.selectNodeContents(node.querySelector(`[data-field-key="${key}"] dd`)!);
              return range.getBoundingClientRect();
            };
            const label = textBox("category"), value = textBox("amount");
            const pool = textBox("pool_name"), order = textBox("order_no"), date = textBox("occurred_on");
            const arrow = node.querySelector("button[aria-expanded]")!.getBoundingClientRect();
            return value.left > label.right && Math.abs(value.right - date.right) <= 1
              && value.top < label.bottom && label.top < value.bottom && value.bottom <= date.top + 1
              && pool.width > 0 && pool.right <= order.left && order.right <= date.left
              && Math.max(pool.top, order.top, date.top) < Math.min(pool.bottom, order.bottom, date.bottom)
              && Math.max(value.right, date.right) <= arrow.left + 1;
          }), { message: `${viewport.width}px ${order} 资金摘要两行紧凑且不遮挡展开按钮` }).toBe(true);
        }
        const purchase = rowFor("HS0065");
        await expect(purchase).not.toContainText("ZC00126");
        await purchase.getByRole("button", { name: "展开详情" }).tap();
        await expect(purchase.getByRole("button", { name: "收起详情" })).toHaveAttribute("aria-expanded", "true");
        for (const text of ["ZC00126", "回收成本", "何一", "王者荣耀账号回收"]) {
          await expect(purchase.getByText(text, { exact: true })).toBeVisible();
        }
        for (const name of ["复制流水号", "复制关联订单号"]) {
          await purchase.getByRole("button", { name, exact: true }).tap({ trial: true });
        }
        await purchase.getByRole("button", { name: "收起详情" }).tap();
        await expect(purchase).not.toContainText("ZC00126");
        await page.goto("/#/operations");
        await page.getByRole("tab", { name: "业务分析", exact: true }).click();
        await page.getByRole("tab", { name: "订单利润", exact: true }).click();
        await expectCompactFields(page.locator(".order-profit-records"), ["net_profit", "trade_date"]);
      }
    });

    test("资金和经营列表将期间快捷项收进筛选", { tag: ["@mock-ui", "@v-finance-overview", "@v-finance-cashflow", "@v-finance-studio", "@v-finance-deposits", "@v-finance-payroll", "@v-finance-reconciliation", "@v-operations-profit", "@v-operations-commission"] }, async ({ page }) => {
      test.setTimeout(120000);
      for (const [path, tab, stat] of [
        ["/#/funds", "资金明细", "总收入"],
        ["/#/funds", "工作室运营", "净额"],
        ["/#/operations", "订单利润", "订单利润"],
        ["/#/operations", "分润对账", "分润合计"],
      ]) {
        await page.goto(path);
        if (path === "/#/operations") await page.getByRole("tab", { name: tab === "订单利润" ? "业务分析" : "人员业绩" }).click();
        await page.getByRole("tab", { name: tab, exact: true }).click();
        const panel = page.getByRole("tabpanel", { name: tab, exact: true });
        const toggle = panel.getByRole("button", { name: /^筛选/ });
        const metric = panel.getByText(stat, { exact: true }).first();
        const funds = path === "/#/funds";
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(panel.getByPlaceholder("开始日期")).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /导出/ })).toBeHidden();
        await expect(metric).toBeVisible();
        await expectStatsAbove(panel);
        await expect(metric).toBeInViewport();
        if (funds) {
          await expectH5Filter(toggle);
          await expect(page.getByRole("heading", { name: "资金中心", exact: true })).toBeVisible();
          const listCard = panel.locator(tab === "资金明细" ? ".finance-cashflow" : ".studio-expense-shell");
          await expect(listCard.locator(":scope > .ant-card-head")).toHaveCount(0);
          await expect(panel.locator(".ui-toolbar-presets")).toHaveCount(0);
          if (tab === "资金明细") {
            await expect(panel.getByRole("searchbox", { name: "流水搜索" })).toBeVisible();
            const search = await panel.locator(".ui-h5-list-query > .ui-filter-search").boundingBox();
            const button = await toggle.boundingBox();
            expect(search).toBeTruthy();
            expect(button).toBeTruthy();
            expect(Math.abs(search!.y - button!.y)).toBeLessThanOrEqual(1);
            expect(Math.abs(search!.height - button!.height)).toBeLessThanOrEqual(1);
            expect(search!.x + search!.width).toBeLessThanOrEqual(button!.x);
          } else {
            await expect(panel.getByRole("button", { name: "记一笔", exact: true })).toBeEnabled();
            await expect(panel.getByText("全部科目", { exact: true })).toHaveCount(0);
            await expect(panel.getByRole("heading", { name: "收支明细", exact: true })).toBeVisible();
          }
          await expect(panel.getByRole("button", { name: "最旧在前" })).toBeVisible();
        }
        await expect(panel.locator(".ui-filter-bar").getByRole("button", { name: "本期", exact: true })).toBeHidden();
        await toggle.click();
        const filterBar = panel.locator(".ui-filter-bar");
        await expect(filterBar.getByPlaceholder("开始日期")).toBeVisible();
        await expect(panel.getByRole("button", { name: "本期", exact: true })).toHaveCount(1);
        await expect(panel.getByRole("button", { name: "最旧在前" })).toBeVisible();
        if (tab !== "工作室运营") {
          await expect(panel.locator(".ui-filter-bar").getByRole("button", { name: /导出/ })).toBeVisible();
        } else {
          await expect(filterBar.getByText("全部科目", { exact: true })).toBeVisible();
        }
        if (funds) {
          await expect(filterBar.getByRole("button", { name: "全部", exact: true })).toBeVisible();
          const previous = filterBar.getByRole("button", { name: "上期", exact: true });
          await previous.tap();
          await expect(previous).toHaveAttribute("aria-pressed", "true");
          await toggle.tap();
          await expect(panel.locator(".ui-toolbar-presets")).toHaveCount(0);
          await toggle.tap();
          await expect(previous).toHaveAttribute("aria-pressed", "true");
          await toggle.tap();
          await panel.getByRole("button", { name: "最旧在前" }).tap();
          await expect(panel.getByRole("button", { name: "最新在前" })).toBeVisible();
        }
      }
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto("/#/funds");
      for (const [tab, title, action] of [
        ["总览", "资金账户", "划转"], ["工作室运营", "工作室运营", "记一笔"],
        ["押金", "押金明细", "新增占用"], ["对账", "资金对账", "新增对账"],
      ]) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        const panel = page.getByRole("tabpanel", { name: tab, exact: true });
        const studio = tab === "工作室运营";
        const deposits = tab === "押金";
        const head = panel.locator(studio ? ".ui-h5-list-query" : ".h5-finance-heading").filter({
          has: page.getByRole("button", { name: action, exact: true }),
        });
        await expect(head).toBeVisible();
        if (!studio) {
          await expect(head.getByRole("heading", { name: title, exact: true })).toBeVisible();
          if (deposits) await expectStatsAbove(panel, ".h5-finance-heading");
        }
        await expect(panel.getByRole("button", { name: action, exact: true })).toHaveCount(1);
        const button = head.getByRole("button", { name: action, exact: true });
        await expect(button).toBeEnabled();
        for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
          await page.setViewportSize(viewport);
          // 资金账户、对账记录和横屏押金明细在汇总卡下方。
          if (tab === "总览" || tab === "对账" || (deposits && viewport.height === 390)) await head.scrollIntoViewIfNeeded();
          await expectToolbarAction(button);
          if (!studio) {
            const heading = head.getByRole("heading", { name: title, exact: true });
            await expect.poll(async () => {
              const [label, create] = await Promise.all([heading.boundingBox(), button.boundingBox()]);
              return label && create && label.x + label.width <= create.x
                && label.y < create.y + create.height && create.y < label.y + label.height;
            }, { message: `${viewport.width}px ${title}与${action}同排且不重叠` }).toBe(true);
          }
          if (studio) {
            const filter = head.getByRole("button", { name: /^筛选/ });
            await expect(filter).toBeInViewport({ ratio: 0.999 });
            await expect.poll(async () => {
              const [create, toggle] = await Promise.all([button.boundingBox(), filter.boundingBox()]);
              return create && toggle && create.x + create.width <= toggle.x
                && Math.abs(create.y - toggle.y) <= 1 && Math.abs(create.height - toggle.height) <= 1;
            }, { message: `${viewport.width}px 记一笔与筛选同排且不重叠` }).toBe(true);
          }
          // WebKit 在小数像素上可能把完全可见的元素报告成 0.9998；同时验证实际触控可达。
          await expect(button).toBeInViewport({ ratio: 0.999 });
          await button.tap({ trial: true });
        }
        await button.tap();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await dialog.locator(".ant-modal-close").tap();
        await expect(dialog).toBeHidden();
      }
    });

    test("手机横竖屏可直接查看分期合约并操作期次", { tag: ["@mock-ui", "@v-business-orders", "@v-business-installments"] }, async ({ page, browserName }, testInfo) => {
      if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const operators = ["何一", "青岚", "林清远"];
      await page.route("**/api/users/options", (route) => route.fulfill({ json: operators.map((display_name, index) => ({
        id: index + 1, username: `operator-${index + 1}`, display_name, is_active: true,
      })) }));
      await page.route(/\/api\/installments\?/, (route) => route.fulfill({ json: {
        total: 1, items: [{
          id: 1, order_id: 941, inst_no: "HS0001-INS01", status: "ACTIVE", display_status: "OVERDUE",
          order: { id: 941, order_no: "HS0001", order_type: "HS" },
          total_receivable: "100.00", paid_amount: "0.00", remaining_receivable: "100.00",
          overdue_days: 12, overdue_remaining: "100.00",
          next_payment: { period_no: 1, due_on: "2026-10-01", remaining_amount: "100.00", is_overdue: true },
          operation_operators: [{ operation_key: "CREATE", operator_user_ids: [1, 2, 3], occurred_at: "2026-09-01T10:30:00" }],
          available_actions: ["pay"], dispositions: [], schedules: [{
            id: 1, period_no: 1, due_on: "2026-10-01", due_amount: "100.00", received_amount: "0.00",
            status: "PENDING", display_status: "OVERDUE", available_actions: ["extend"],
          }],
        }],
      } }));
      const order = { id: 941, order_no: "HS0001", order_type: "HS", status: "INSTALLMENT", account_id: null, trade_date: "2026-10-01" };
      await page.route(/\/api\/orders\/941(?:\/ledger-row)?(?:\?|$)/, (route) => route.fulfill({ json: order }));
      await page.goto("/#/business/collections");
      const contract = page.getByRole("button", { name: "HS0001-INS01", exact: true });
      const card = page.locator(".contract-h5-row").filter({ has: contract });
      await expect(card.getByText("逾期", { exact: true })).toBeVisible();
      await expect(card.locator('[data-field-key="overdue_remaining"]')).toContainText("逾期未收");
      await expect(card.locator('[data-field-key="overdue_remaining"] dd')).toContainText("100.00");
      await expect(card.getByRole("progressbar", { name: "回款进度" })).toHaveAttribute("value", "0");
      await expect(page.getByRole("button", { name: "复制合约编号" })).toHaveCount(0);
      await contract.tap();
      const drawer = page.getByRole("dialog", { name: "合约详情", exact: true });
      const drawerSurface = page.locator(".h5-contract-drawer .ant-drawer-content");
      const appSurface = page.locator(".app-shell");
      const pageGradient = (element: Element) => getComputedStyle(element).backgroundImage;
      const lightGradient = await appSurface.evaluate(pageGradient);
      expect(lightGradient.startsWith("linear-gradient(")).toBe(true);
      await expect(drawerSurface).toHaveCSS("background-image", lightGradient);
      await expect(drawer.locator(".ant-drawer-body")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const back = drawer.getByRole("button", { name: "返回分期与回款" });
      const actions = drawer.getByRole("button", { name: "操作", exact: true });
      const detail = drawer.locator(".installment-detail-stack");
      const summary = drawer.locator(".h5-detail-group:has(.h5-contract-remaining)");
      await expect(actions).toHaveCSS("height", "36px");
      await expect(actions).toHaveCSS("font-weight", "700");
      await expect(actions).toHaveCSS("background-image", "none");
      await expect(actions).toHaveCSS("background-color", await summary.evaluate(node => getComputedStyle(node).backgroundColor));
      await actions.tap();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem").first()).toHaveText("登记收款");
      await expect(menu.getByRole("menuitem", { name: "登记收款", exact: true })).toBeEnabled();
      await expect(menu.getByRole("menuitem", { name: "换绑交付", exact: true })).toBeDisabled();
      await expect(menu.getByRole("separator")).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "终止分期并退款", exact: true })).toBeVisible();
      await actions.tap();
      await expect(summary.locator("dt")).toHaveText(["合约号", "状态", "还款客户", "剩余应收", "逾期到期日", "第1期逾期未收", "逾期天数", "累计逾期未收"]);
      await expect(summary.locator('[data-field-key="overdue_days"] dd')).toContainText("12 天");
      await expect(summary.locator('[data-field-key="overdue_total"] dd')).toContainText("100.00");
      await expect(summary.locator('[data-field-key="next_remaining"] dd')).toContainText("100.00");
      await expect(drawer.getByText("总应收", { exact: true })).toBeHidden();
      const scheduleStatus = detail.locator('.h5-contract-schedule [data-field-key="status"]');
      const overdue = scheduleStatus.getByText("逾期", { exact: true });
      await expect(overdue).toBeVisible();
      await expect(scheduleStatus.locator("dt")).toBeHidden();
      const extension = detail.getByRole("button", { name: "延期", exact: true });
      const operationDetails = detail.getByRole("table", { name: "动作明细", exact: true });
      await expect(detail.locator(".h5-contract-schedule .ant-pagination")).toHaveCount(0);
      await expect(operationDetails.getByRole("cell", { name: "建单", exact: true })).toBeVisible();
      await expect(operationDetails.getByRole("combobox", { name: "编辑建单操作人" })).toBeVisible();
      const operatorNames = operationDetails.locator(".ant-select-selection-item-content");
      await expect(operatorNames).toHaveText(operators);
      const historyToggle = detail.locator("summary").filter({ hasText: "动作明细" });
      await historyToggle.tap();
      await expect(operationDetails).toBeHidden();
      await historyToggle.tap();
      await expect(operationDetails).toBeVisible();
      for (const viewport of [{ width: 320, height: 680 }, { width: 375, height: 812 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await checkDetailTable(operationDetails, [
          "动作", "期次", "收支方向", "动作金额", "资金账户", "流水编号", "备注／原因", "操作人", "动作时间",
        ], viewport.width, true);
        await expect.poll(() => operatorNames.evaluateAll(names => names.every(name =>
          Math.abs(name.getBoundingClientRect().top - names[0].getBoundingClientRect().top) <= 1
            && name.scrollWidth <= name.clientWidth + 1,
        )), { message: "多名操作人同一行显示且姓名完整" }).toBe(true);
        await expect.poll(() => operationDetails.locator("td.ui-table-date").evaluate(cell => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          return range.getClientRects().length === 1 && cell.scrollWidth <= cell.clientWidth + 1;
        }), { message: "动作日期和时分在同一行内完整展示" }).toBe(true);
        await expect.poll(async () => {
          const [badge, button] = await Promise.all([overdue.boundingBox(), extension.boundingBox()]);
          return badge && button ? button.x - badge.x - badge.width : 0;
        }).toBeGreaterThanOrEqual(12);
        await expect.poll(async () => {
          const [cardBounds, actionRow] = await Promise.all([
            summary.boundingBox(), drawer.locator(".h5-drilldown-page__actions").boundingBox(),
          ]);
          return cardBounds && actionRow ? Math.round(cardBounds.y - actionRow.y - actionRow.height) : null;
        }).toBe(8);
        await expect.poll(() => summary.evaluate((card) => {
          const fields = card.querySelectorAll(":scope > div");
          const [number, status] = Array.from(fields);
          const [left, right] = [number, status].map(field => field.getBoundingClientRect());
          return Math.abs(left.top - right.top) <= 1 && left.right <= right.left && [number, status].every((field) => {
            const label = field.querySelector("dt")!.getBoundingClientRect();
            const value = field.querySelector("dd")!.getBoundingClientRect();
            return label.right <= value.left && value.right <= field.getBoundingClientRect().right + 1;
          });
        })).toBe(true);
        const copyNumber = drawer.getByRole("button", { name: "复制合约编号", exact: true });
        await expect(copyNumber).toHaveCSS("width", "24px");
        await expect.poll(() => copyNumber.evaluate(button =>
          button.previousElementSibling!.getBoundingClientRect().height,
        ), { message: "合约号完整显示在一行" }).toBeLessThanOrEqual(24);
        for (const date of [summary.locator('[data-field-key="next_due_on"]'), detail.locator('.h5-contract-schedule [data-field-key="due_on"]')]) {
          await expect.poll(() => date.evaluate(field => {
            const label = field.querySelector("dt")!.getBoundingClientRect();
            const value = field.querySelector("dd")!.getBoundingClientRect();
            const next = field.nextElementSibling!.getBoundingClientRect();
            return label.height <= 24 && value.height <= 24 && label.bottom > value.top && value.bottom > label.top
              && value.left >= label.right && value.left - label.right <= 6 && value.right < next.left;
          }), { message: "到期日和日期紧跟在同一行，不挤到相邻字段" }).toBe(true);
        }
        const received = detail.locator('.h5-contract-schedule [data-field-key="received_amount"]');
        await expect.poll(async () => {
          const [badge, label, amount, action] = await Promise.all([
            overdue.boundingBox(), received.locator("dt").boundingBox(), received.locator("dd").boundingBox(), extension.boundingBox(),
          ]);
          return badge && label && amount && action && Math.abs(badge.x - label.x) <= 1
            && action.x - amount.x - amount.width >= 12;
        }, { message: "已收金额与状态左侧对齐，并与操作按钮保持距离" }).toBe(true);
        await copyNumber.tap({ trial: browserName !== "chromium" });
        if (browserName === "chromium") await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("HS0001-INS01");
        await expect(drawer.getByRole("heading", { name: "合约详情" })).toBeInViewport();
        await expect(summary).toHaveCSS("box-shadow", /.+px/);
        await expect(detail).toHaveCSS("border-radius", await summary.evaluate(node => getComputedStyle(node).borderRadius));
        await expect(drawer.locator(".topbar__brand")).toBeInViewport();
        await expect(back).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(back).toHaveCSS("width", "44px");
        await expect(back).toHaveCSS("height", "44px");
        await back.tap({ trial: true });
        for (const control of [actions, extension]) {
          await expect.poll(() => control.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            if (rect.width <= 0 || rect.left < 0 || rect.right > window.innerWidth) return false;
            for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
              if (getComputedStyle(ancestor).overflowX === "visible") continue;
              const left = ancestor.getBoundingClientRect().left + ancestor.clientLeft;
              if (rect.left < left - 1 || rect.right > left + ancestor.clientWidth + 1) return false;
            }
            return true;
          })).toBe(true);
        }
      }
      await drawer.getByText("金额与合约资料", { exact: true }).tap();
      await drawer.getByRole("link", { name: "HS0001", exact: true }).tap();
      await expect(page).toHaveURL(/#\/business\/ledger\/941$/);
      const orderDetail = page.getByRole("region", { name: "订单详情", exact: true });
      await expect(appSurface).toHaveCSS("background-image", lightGradient);
      await expect(orderDetail.locator('.h5-ledger-summary [data-field-key="order_no"] dd')).toHaveText("HS0001");
      await page.getByRole("button", { name: "返回分期与回款" }).tap();
      await expect(drawer.getByRole("heading", { name: "合约详情" })).toBeVisible();
      await back.tap();
      await expect(drawer).toBeHidden();
      await contract.tap();
      await extension.tap();
      await expect(page.getByRole("dialog", { name: /延期/ })).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.reload();
      const desktopContract = page.getByRole("row").filter({ hasText: "HS0001-INS01" });
      await desktopContract.getByRole("button", { name: /expand|展开/i }).click();
      await expect(page.getByRole("table", { name: "动作明细", exact: true }).getByRole("cell", { name: "建单", exact: true })).toBeVisible();
      const desktopCopy = page.getByRole("button", { name: "复制合约编号", exact: true });
      await expect(desktopCopy).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("tech-black-contract-detail-pc.png"), animations: "disabled" });
      if (browserName === "chromium") {
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await desktopCopy.click();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("HS0001-INS01");
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "dark"));
      await page.goto("/#/business/ledger");
      await page.goto("/#/business/collections");
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await contract.tap();
      const darkGradient = await appSurface.evaluate(pageGradient);
      expect(darkGradient.startsWith("linear-gradient(")).toBe(true);
      expect(darkGradient).not.toBe(lightGradient);
      await expect(drawerSurface).toHaveCSS("background-image", darkGradient);
      await expect(actions).toHaveCSS("font-weight", "700");
      await expect(actions).toHaveCSS("background-color", await summary.evaluate(node => getComputedStyle(node).backgroundColor));
      await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "black"));
      await page.reload();
      await expect(drawer.getByRole("heading", { name: "合约详情" })).toBeVisible();
      await expect(actions).toHaveCSS("color", "rgb(89, 229, 255)");
      await expect(summary).toHaveCSS("background-image", /^linear-gradient/);
      await page.screenshot({ path: testInfo.outputPath("tech-black-contract-detail.png"), animations: "disabled" });
    });

    test("手机从游戏列表编辑时直接看到所选游戏的编辑区", { tag: ["@mock-ui", "@v-settings-config"] }, async ({ page }) => {
      const games = Array.from({ length: 8 }, (_, i) => ({
        id: i + 1, value: `G${i + 1}`, name: `测试游戏${i + 1}`, sort_order: i,
        is_active: true, is_default: false, channel_regions: [],
      }));
      await page.route("**/api/game-types*", (route) => route.fulfill({ json: games }));
      for (const viewport of [{ width: 320, height: 640 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/settings/config-center/master/game-types");
        const gameRow = page.getByRole("row").filter({ hasText: "测试游戏2" });
        await expect(gameRow).toBeVisible();
        if (await gameRow.getByRole("button", { name: "更多字段" }).isVisible()) await gameRow.getByRole("button", { name: "更多字段" }).tap();
        await page.getByRole("button", { name: "编辑测试游戏2", exact: true }).tap();
        const editor = page.getByRole("region", { name: "编辑游戏类型", exact: true });
        const name = page.locator('input[name="game_type_name"]');
        await expect(editor).toBeFocused();
        await expect(name).toBeInViewport({ ratio: 1 });
        await expect(name).toHaveValue("测试游戏2");
        await expect(name).not.toBeFocused();
        await page.getByRole("button", { name: "取消", exact: true }).tap();
        await expect(editor).toBeHidden();
      }
    });

    test("手机编辑表单字段后直接看到本行的编辑内容", { tag: ["@mock-ui", "@v-settings-config"] }, async ({ page }) => {
      for (const viewport of [{ width: 320, height: 640 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/settings/config-center/field/form-fields");
        const fieldRow = page.getByRole("row").filter({ hasText: "游戏类型" }).first();
        await expect(fieldRow).toBeVisible();
        if (await fieldRow.getByRole("button", { name: "更多字段" }).isVisible()) await fieldRow.getByRole("button", { name: "更多字段" }).tap();
        await page.getByRole("button", { name: "编辑游戏类型", exact: true }).tap();
        const editor = page.getByRole("group", { name: "编辑区游戏类型", exact: true });
        await expect(editor).toBeFocused();
        const label = editor.getByPlaceholder("页面显示名");
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(label).not.toBeFocused();
      }
    });

    test("手机列表字段可勾选，记录和行操作占据主要可用宽度", { tag: ["@mock-ui", "@v-settings-config"] }, async ({ page, browserName }) => {
      if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.route("**/api/list-columns", route => route.fulfill({ json: [{
        code: "LEDGER", label: "订单台账", revision: "test-revision",
        columns: [
          { key: "order_no", label: "订单号", is_visible: true, locked: false, sort_order: 10 },
          { key: "game_account", label: "游戏账号", is_visible: true, locked: false, sort_order: 20 },
        ],
      }] }));
      await page.goto("/#/settings/config-center/field/list-columns");
      const row = page.getByTestId("list-columns-detail").locator(".ant-table-row").first();
      const checkbox = row.getByRole("checkbox");
      const keys = page.getByRole("checkbox", { name: "查看字段键" });
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(checkbox).toBeVisible();
        const selection = await row.getByRole("cell").filter({ has: page.getByRole("checkbox") }).boundingBox();
        expect(selection!.width).toBeLessThanOrEqual(44);
        await checkbox.check();
        await expect(page.getByRole("button", { name: "隐藏所选列" })).toBeEnabled();
        if (await row.getByRole("button", { name: "更多字段" }).isVisible()) await row.getByRole("button", { name: "更多字段" }).tap();
        await expect(row.getByRole("button", { name: /^下移_/ })).toBeVisible();
        await checkbox.uncheck();
        await expect(page.getByRole("button", { name: "隐藏所选列" })).toBeDisabled();
        await keys.check();
        await expect(row.getByText("字段键", { exact: true })).toBeVisible();
        const copyKey = row.getByRole("button", { name: "复制字段键", exact: true });
        await expect(copyKey).toHaveCSS("width", "24px");
        await expect(copyKey).toHaveCSS("height", "24px");
        if (browserName === "chromium") {
          const fieldKey = await row.locator(".ui-copyable-value > span").textContent();
          await copyKey.tap();
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(fieldKey);
        }
        await keys.uncheck();
        await expect(row.getByText("字段键", { exact: true })).toBeHidden();
      }
    });

    test("手机会话双搜索框与筛选工具栏横竖屏不溢出，折叠保留关键词", { tag: ["@mock-ui", "@v-workbench-acquisition"] }, async ({ page }) => {
      await page.goto("/#/workbench/acquisition");
      const name = page.getByRole("textbox", { name: "搜索会话" });
      const content = page.getByRole("textbox", { name: "搜索聊天内容" });
      const submit = page.getByRole("button", { name: "搜索会话", exact: true });
      await name.fill("客户");
      await content.fill("回收");
      for (const viewport of [{ width: 320, height: 667 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        const toggle = page.getByRole("button", { name: "筛选", exact: true });
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        for (const control of [submit, toggle]) await expect(control).toHaveCSS("height", "36px");
        await toggle.tap();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        const panel = page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
        await expect(panel).toBeVisible();
        for (const control of [name, content, submit, toggle, panel]) {
          await expect.poll(() => control.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
          })).toBe(true);
        }
        await toggle.tap();
        await expect(panel).toBeHidden();
        await expect(name).toHaveValue("客户");
        await expect(content).toHaveValue("回收");
      }
    });

    test("手机深浅色下窄屏搜索可清空，筛选按钮不挤出屏幕", { tag: ["@mock-ui", "@v-settings-config", "@v-business-inventory"] }, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto("/#/settings/config-center");
      for (const theme of ["light", "dark"]) {
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.goto("/#/settings/config-center");
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const field = page.getByRole("textbox", { name: "搜索配置" });
        await field.fill("无匹配配置-000");
        await expect(page.getByText("未找到匹配的配置")).toBeVisible();
        const box = page.locator(".ui-search-field").filter({ has: field });
        await expect(box).toHaveCSS("height", "36px");
        await box.locator(".ant-input-clear-icon").tap();
        await expect(field).toHaveValue("");
        await expect(page.getByRole("link", { name: "工作台与偏好" })).toBeVisible();

        await page.goto("/#/business/inventory");
        const query = page.locator(".ui-h5-list-query:visible");
        const search = query.getByRole("searchbox", { name: "搜索库存账号" });
        await search.fill("HS0001");
        const filters = query.getByRole("button", { name: /^筛选/ });
        await expect(filters).toBeInViewport({ ratio: 0.99 });
        await expectH5Filter(filters);
        await expect(filters.locator(".anticon-filter")).toBeVisible();
        await expect.poll(() => query.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await query.locator(".ant-input-clear-icon").tap();
        await expect(search).toHaveValue("");
      }
    });

    test("库存和订单统计在列表卡内排在筛选之后、数据之前，台账、分期和客户列表可以收起筛选并保留时序选择", { tag: ["@mock-ui", "@v-business-inventory", "@v-business-orders", "@v-business-installments", "@v-customers-profiles", "@v-customers-counterparty", "@v-customers-leads"] }, async ({ page }) => {
      for (const [entry, tab, belowStats, action, exportLabel] of [
        ["/#/business/inventory", "库存中心", ".inventory-h5-list, .ui-datatable", null, "导出"],
        [null, "订单台账", ".orders-h5-list", null, "导出"],
        [null, "分期与回款", '[aria-label="分期合约列表"]', null, "导出分期与回款数据"],
        ["/#/customers", "客户档案", ".h5-party-panel .h5-card-list", "新建", "导出客户数据"],
        [null, "合作方", null, "新建", null],
        [null, "客户需求池", ".h5-party-panel .h5-card-list", "新建", null],
      ] as const) {
        if (entry) await page.goto(entry);
        await page.getByRole("tab", { name: tab, exact: true }).click();
        const panel = page.getByRole("tabpanel", { name: tab, exact: true });
        const ledger = tab === "库存中心" || tab === "订单台账";
        const business = ledger || tab === "分期与回款";
        const statsScope = ledger ? panel.locator(".ant-card-body").filter({ has: page.getByRole("searchbox") }) : panel;
        const filters = panel.getByRole("button", { name: /^筛选/ });
        const oldest = panel.getByRole("button", { name: "最旧在前" });
        const head = panel.locator(".ant-card-head").filter({ has: page.getByText(tab, { exact: true }) });
        const viewports = [{ width: 844, height: 390 }, { width: 390, height: 844 }];
        if (action) viewports.unshift({ width: 320, height: 680 });
        for (const viewport of viewports) {
          await page.setViewportSize(viewport);
          const query = panel.locator(".ui-h5-list-query");
          await expect(query).toBeVisible();
          await expectH5Filter(filters);
          await expect.poll(() => query.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await expect(head).toBeHidden();
          if (tab === "分期与回款") {
            await expect(query.locator(".ant-picker-range")).toHaveCount(0);
            if (await panel.getByRole("button", { name: "本期", exact: true }).count() === 0) await filters.click();
            for (const preset of ["本期", "上期", "全部"]) {
              await expect(panel.getByRole("button", { name: preset, exact: true })).toBeInViewport();
            }
            await filters.click();
          } else {
            await expect(query.locator(".ant-input-affix-wrapper")).toHaveCSS("height", "36px");
            await expect(query.locator(".ant-input-search-button")).toHaveCSS("height", "36px");
            await expect.poll(() => query.evaluate(node => {
              const submit = node.querySelector(".ant-input-search-button")!.getBoundingClientRect();
              return submit.width >= 36 && submit.right <= node.querySelector("input")!.getBoundingClientRect().left + 1;
            }), { message: "搜索按钮位于关键词左侧" }).toBe(true);
            if (action) {
              await expect(page.getByRole("button", { name: action, exact: true })).toHaveCount(1);
              const button = query.getByRole("button", { name: action, exact: true });
              await expect.poll(async () => {
                const [search, filter, create] = await Promise.all([
                  query.locator(".ui-filter-search").boundingBox(), filters.boundingBox(), button.boundingBox(),
                ]);
                return !!search && !!filter && !!create && Math.abs(search.y - filter.y) <= 1
                  && Math.abs(filter.y - create.y) <= 1 && search.x + search.width <= filter.x
                  && filter.x + filter.width <= create.x && create.height >= 36;
              }, { message: tab + "搜索、筛选和新建同排，无重叠" }).toBe(true);
              await expect(button).toBeInViewport({ ratio: 0.999 });
              await button.tap({ trial: true });
            } else {
              await expect(panel.getByRole("button", { name: /^新建(订单)?$/ })).toHaveCount(0);
            }
          }
        }
        await expect(filters).toHaveAttribute("aria-expanded", "false");
        if (exportLabel) await expect(panel.getByRole("button", { name: exportLabel, exact: true })).toBeHidden();
        await expect(oldest).toBeHidden();
        if (business) {
          const cards = statsScope.locator(".ui-stat:visible");
          const labels = {
            "库存中心": ["在库账号", "在途成本", "超7天库存账号", "超30天库存账号"],
            "订单台账": ["订单总量", "进行中", "已完成", "已取消"],
            "分期与回款": ["合约数", "总应收", "已收合计", "剩余应收", /^今日应收/, /^未来3天到期/, /^逾期合约/],
          }[tab];
          await expect(cards.locator(".ui-stat__label")).toHaveText(labels);
          await expect.poll(() => cards.evaluateAll((nodes) => {
            const tops = nodes.map((node) => node.getBoundingClientRect().top);
            return [...new Set(tops)].map((top) => tops.filter((value) => value === top).length);
          })).toEqual(tab === "分期与回款" ? [2, 2, 2, 1] : [2, 2]);
          await expect.poll(() => cards.evaluateAll(nodes => nodes.every(node => {
            const icon = node.querySelector("svg[data-kind]")!.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(node.querySelector(".ui-stat__value")!);
            const value = text.getBoundingClientRect();
            return icon.width > 0 && icon.left >= value.right - 1 && icon.right <= node.getBoundingClientRect().right + 1;
          })), { message: "双列统计卡的图标位于数字右侧且不遮挡" }).toBe(true);
        }
        async function expectStatsPosition(expanded: boolean) {
          if (!belowStats) return;
          await expectStatsAbove(statsScope, belowStats);
          if (!ledger) return;
          const toolbar = expanded ? statsScope.locator(".business-ledger-filters") : statsScope.getByRole("button", { name: /^筛选/ });
          const stats = statsScope.locator(".ui-stat-row");
          await expect(toolbar).toBeVisible();
          await expect.poll(async () => {
            const [toolbarBox, statsBox] = await Promise.all([toolbar.boundingBox(), stats.boundingBox()]);
            return Boolean(toolbarBox && statsBox && toolbarBox.y + toolbarBox.height <= statsBox.y + 1);
          }).toBe(true);
        }
        await expectStatsPosition(false);
        if (tab === "订单台账") {
          await panel.getByLabel("搜索订单", { exact: true }).fill("不存在的订单-000");
          const empty = panel.getByText("没有符合条件的订单", { exact: true });
          await expect.poll(() => empty.evaluate((node) => {
            const text = document.createRange();
            text.selectNodeContents(node);
            const rect = text.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth;
          })).toBe(true);
        }
        await filters.click();
        if (tab === "分期与回款") {
          const filterBar = panel.locator(".ui-filter-bar");
          await expect(filterBar.locator(".ant-picker-range")).toBeVisible();
          await expect(filterBar.locator(".ui-toolbar-presets")).toHaveCount(1);
        }
        if (exportLabel) {
          await expect(panel.getByRole("button", { name: exportLabel, exact: true })).toHaveCount(1);
          await expect(panel.locator(".ui-filter-bar").getByRole("button", { name: exportLabel, exact: true })).toBeVisible();
        }
        await oldest.click();
        await filters.click();
        await expect(oldest).toBeHidden();
        await filters.click();
        await expect(oldest).toHaveAttribute("aria-pressed", "true");
        await expectStatsPosition(true);
      }
    });

    test("手机订单台账按订单状态展示两行摘要，区分零值、亏损和缺失金额", { tag: ["@mock-ui", "@v-business-orders"] }, async ({ page }) => {
      const items = [
        { id: 101, order_no: "HS0101", order_type: "HS", business_type: "RECOVERY", status: "COMPLETED", account_id: 101, account_status: "SOLD", account_game_type: "game_legacy", account_game_type_label: "王者荣耀", account_game_account: "123450101", sale_amount: "5688.00", profit_base: "-1051.28", allocation_status: "allocated", sale_at: "2026-11-27T23:45:00",
          customers: [{ id: 7, role: "SELLER", name: "清川" }, { id: 8, role: "BUYER", name: "鹿鸣" }] },
        { id: 102, order_no: "TH0102", order_type: "TH", business_type: "PICKUP", status: "COMPLETED", account_id: null, sale_amount: "0.00", profit_base: "0.00" },
        { id: 103, order_no: "HS0103", order_type: "HS", business_type: "RECOVERY", status: "INSTALLMENT", account_game_type: "game_test", installment_status: "PENDING", installment_display_status: "OVERDUE", installment_paid: "35.54", allocation_status: "pending", sale_at: "2026-11-26T00:01:00" },
        { id: 104, order_no: "TH0104", order_type: "TH", business_type: "PICKUP", status: "ACTIVE", account_game_account: "12345678", inventory_entry_at: "2026-11-25T09:50:00", cost_amount: "81.17", sale_at: "2026-11-25T13:00:00" },
        { id: 105, order_no: "DG0105", order_type: "DG", business_type: "CONSIGNMENT", status: "ACTIVE", business_operator: "代挂经办人" },
        { id: 106, order_no: "HS0106", order_type: "HS", business_type: "RECOVERY", status: "CANCELLED", business_operator: "撤单经办人", sale_at: "2026-11-24T09:00:00" },
        { id: 107, order_no: "TH0107", order_type: "TH", business_type: "PICKUP", status: "COMPLETED", account_id: 107, account_status: "WAITING", sale_amount: null, profit_base: "28.36" },
      ].map((order) => ({ trade_date: "2026-11-19", outbound_at: "2026-12-01T08:00:00", ...order }));
      await page.route(/\/api\/game-types(?:\?|$)/, (route) => route.fulfill({ json: [{ value: "game_test", name: "和平精英" }] }));
      await page.route(/\/api\/orders(?:\?|$)/, (route) => route.fulfill({ json: { total: items.length, items } }));
      await page.goto("/#/business/ledger");
      const ledger = page.getByLabel("订单列表", { exact: true });
      const row = (number: string) => ledger.getByRole("button").filter({ hasText: number });
      await expect(ledger.getByRole("button")).toHaveCount(items.length);
      for (const [orderNo, identity, status, left, right] of [
        ["HS0101", "王者荣耀 · 123450101", "已完成", "售出金额 ¥5,688.00", "利润 ¥-1,051.28"],
        ["TH0102", "订单详情", "已完成", "售出金额 ¥0.00", "利润 ¥0.00"],
        ["HS0103", "和平精英", "分期中", "售出金额", "分期已收 ¥35.54"],
        ["TH0104", "12345678", "进行中", "11-25", "81.17"],
        ["DG0105", "订单详情", "进行中", "11-19", "代挂经办人"],
        ["HS0106", "订单详情", "已取消", "11-19", "撤单经办人"],
      ]) {
        const summary = row(orderNo);
        await expect(summary.locator(".h5-account-card__identity")).toHaveText(identity);
        await expect(summary.locator(".h5-card-button__status")).toHaveText(status);
        const fields = summary.locator(".h5-card-button__fields");
        await expect(fields.getByText(orderNo, { exact: true })).toBeVisible();
        const texts = await fields.innerText();
        expect(texts.startsWith(orderNo)).toBe(true);
        expect(texts.indexOf(left)).toBeGreaterThan(0);
        expect(texts.indexOf(right)).toBeGreaterThan(texts.indexOf(left));
      }
      await expect(row("TH0107")).toContainText("已完成");
      await expect(row("TH0107")).not.toContainText(/28\.36|0\.00/);
      await expect(row("HS0101").locator(".orders-h5-row__secondary-status")).toHaveText("已分润");
      await expect(row("HS0103").locator(".orders-h5-row__secondary-status .ant-tag")).toHaveText(["逾期", "未分润"]);
      await expect(ledger.locator("time")).toHaveText(["2026-11-27", "2026-11-26"]);
      const withParties = ledger.locator(".orders-h5-row").filter({ hasText: "HS0101" });
      await expect(withParties.getByRole("link")).toHaveText(["清川", "鹿鸣"]);
      for (const number of ["HS0101", "HS0103"]) {
        await expect.poll(() => row(number).evaluate(node => {
          const date = node.querySelector("time")!.getBoundingClientRect();
          const tags = Array.from(node.querySelectorAll(".ui-status-tag"), tag => tag.getBoundingClientRect());
          return tags.every(tag => tag.bottom <= date.top && Math.abs(tag.right - date.right) <= 1);
        }), { message: "售出日期在全部状态标签下方并靠右对齐" }).toBe(true);
      }
      const themeColors = [];
      for (const theme of ["light", "dark"]) {
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const overdue = row("HS0103").getByText("逾期", { exact: true });
        const installment = row("HS0103").getByText("分期中", { exact: true });
        const colors = [];
        for (const tag of [overdue, installment, row("TH0104").getByText("进行中", { exact: true })]) {
          await expect(tag).toHaveCSS("border-radius", "8px");
          await expect(tag).toHaveCSS("min-height", "24px");
          expect(await tag.evaluate(node => Math.round(parseFloat(getComputedStyle(node).fontSize)))).toBe(13);
          colors.push(await tag.evaluate(node => getComputedStyle(node).color));
        }
        expect(new Set(colors).size).toBe(3);
        themeColors.push(colors[0]);
      }
      expect(themeColors[0]).not.toBe(themeColors[1]);
      const longLabel = "已完成并确认全部交付手续";
      await page.route(/\/api\/option-sets(?:\?|$)/, route => route.fulfill({ json: {
        items: [{ code: "ORDER_STATUS", options: [{ value: "COMPLETED", label: longLabel, is_active: true }] }],
      } }));
      await page.reload();
      await expect(row("HS0101").getByText(longLabel)).toBeVisible();
      for (const viewport of [{ width: 320, height: 667 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await expect.poll(() => withParties.evaluate(node => {
          const date = node.querySelector("time")!.getBoundingClientRect();
          const [seller, buyer] = Array.from(node.querySelectorAll("a"), link => link.getBoundingClientRect());
          return Math.abs(seller.top + seller.height / 2 - date.top - date.height / 2) <= 3
            && Math.max(seller.right, buyer.right) <= date.left;
        }), { message: "售出日期与参与方首行对齐，避开客户链接" }).toBe(true);
        await expect.poll(() => ledger.evaluate((node) => {
          const tags = Array.from(node.querySelectorAll(".orders-h5-row__main .ant-tag"), tag => tag.getBoundingClientRect());
          return Math.max(...tags.map(tag => tag.right)) - Math.min(...tags.map(tag => tag.right));
        })).toBeLessThanOrEqual(1);
        await expect.poll(() => ledger.locator(".orders-h5-row__main").evaluateAll(rows => {
          const singles = rows.filter(row => row.querySelectorAll(".ui-status-tag").length === 1);
          return singles.length > 0 && singles.every(row => {
            const box = row.getBoundingClientRect();
            const tag = row.querySelector(".ui-status-tag")!.getBoundingClientRect();
            const arrow = row.querySelector(".h5-card-button__arrow")!.getBoundingClientRect();
            const fields = row.querySelector(".h5-card-button__fields")!.getBoundingClientRect();
            const center = (r: DOMRect) => r.top + r.height / 2;
            return Math.abs(center(tag) - center(box)) <= 1 && Math.abs(center(tag) - center(arrow)) <= 1
              && fields.right <= tag.left && tag.right <= arrow.left;
          });
        }), { message: "订单只有一个状态时，在整行内居中并避开金额" }).toBe(true);
        const summary = row("HS0101");
        await expect.poll(() => summary.evaluate((node) => {
          const identity = node.querySelector(".h5-account-card__identity")!.getBoundingClientRect();
          const tag = node.querySelector(".h5-card-button__status .ant-tag")!;
          const status = tag.getBoundingClientRect();
          const fields = node.querySelector(".h5-card-button__fields")!.getBoundingClientRect();
          const values = node.querySelectorAll<HTMLElement>(".h5-card-button__fields > span");
          return Math.max(identity.top, status.top) < Math.min(identity.bottom, status.bottom)
            && tag.scrollWidth <= tag.clientWidth + 1 && (innerWidth > 320 || status.height > 24)
            && Math.max(identity.bottom, status.bottom) <= fields.top + 1
            && Array.from(values).every((value) => value.scrollWidth <= value.clientWidth + 1)
            && node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth;
        })).toBe(true);
      }
      await page.route(/\/api\/list-columns$/, (route) => route.fulfill({ json: [{
        code: "LEDGER", columns: ["account_game_account", "order_no", "sale_at"].map((key) => ({ key, is_visible: false })),
      }] }));
      await page.reload();
      const gameOnly = ledger.getByRole("button").filter({ hasText: "王者荣耀" });
      await expect(gameOnly.locator(".h5-account-card__identity")).toHaveText("王者荣耀");
      await expect(gameOnly).not.toContainText("HS0101");
      await expect(ledger.locator("time")).toHaveCount(0);
      await expect(gameOnly).toContainText("5,688.00");
    });

    test("手机订单台账查看历史订单后保留筛选、分页和滚动位置，直达详情可查订单", { tag: ["@mock-ui", "@v-business-orders"] }, async ({ page }) => {
      const orders = Array.from({ length: 20 }, (_, index) => ({
        id: 200 + index, order_no: `HS0${200 + index}`, order_type: "HS", business_type: "RECOVERY",
        status: "COMPLETED", account_id: null, trade_date: "2026-11-23",
      }));
      await page.route(/\/api\/orders(?:\?|$)/, (route) => {
        const params = new URL(route.request().url()).searchParams;
        const matching = orders.filter((order) => order.order_no.includes(params.get("keyword") ?? ""));
        const offset = Number(params.get("offset") ?? 0);
        const limit = Number(params.get("limit") ?? 10);
        return route.fulfill({ json: { total: matching.length, items: matching.slice(offset, offset + limit) } });
      });
      await page.route(/\/api\/orders\/218(?:\?|$)/, (route) => route.fulfill({ json: { ...orders[18], note: "历史订单备注" } }));
      await page.route(/\/api\/orders\/218\/ledger-row(?:\?|$)/, (route) => route.fulfill({ json: orders[18] }));
      await page.goto("/#/business/ledger");
      const search = page.getByLabel("搜索订单", { exact: true });
      const list = page.getByLabel("订单列表", { exact: true });
      const nav = page.getByRole("navigation", { name: "主导航" });
      await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === "/api/orders" && url.searchParams.get("keyword") === "HS02";
        }),
        search.fill("HS02"),
      ]);
      const pager = page.getByLabel("订单列表分页", { exact: true });
      const next = pager.getByRole("button", { name: "下一页" });
      const previous = pager.getByRole("button", { name: "上一页" });
      await expect(pager.getByText("共 20 条")).toBeVisible();
      await expect(previous).toBeDisabled();
      for (const viewport of [{ width: 320, height: 667 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await expect(pager.locator(".ant-pagination-options")).toBeVisible();
        await expect(next).toHaveCSS("height", "30px");
        await expect.poll(() => pager.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await next.tap();
      const summary = list.getByRole("button").filter({ hasText: "HS0218" });
      await expect(summary).toBeVisible();
      await expect(next).toBeDisabled();
      await expect(previous).toBeEnabled();
      await search.evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
      const atToolbar = (await summary.boundingBox())!.y;
      await summary.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      const before = (await summary.boundingBox())!.y;
      expect(Math.abs(before - atToolbar)).toBeGreaterThan(20);
      await summary.tap();
      await expect(page).toHaveURL(/#\/business\/ledger\/218(?:\?|$)/);
      await expect(page.getByRole("heading", { name: "订单详情", exact: true })).toBeInViewport();
      await expect(nav).toBeHidden();
      await expect(page.getByText("历史订单备注", { exact: true })).toBeVisible();
      await page.goBack();
      await expect(search).toHaveValue("HS02");
      await expect(nav).toBeVisible();
      await expect(summary).toBeInViewport();
      await expect.poll(async () => {
        const box = await summary.boundingBox();
        return box ? Math.abs(box.y - before) : Infinity;
      }).toBeLessThan(3);
      await page.goto("/#/business/ledger/218");
      await page.reload();
      await expect(page.getByText("历史订单备注", { exact: true })).toBeVisible();
      await expect(nav).toBeHidden();
      await page.getByRole("button", { name: "返回订单列表" }).tap();
      await expect(page).toHaveURL(/#\/business\/ledger$/);
      await expect(nav).toBeVisible();
      await expect(list.getByRole("button").filter({ hasText: "HS0200" })).toBeVisible();
    });

    test("横竖屏都从我的访问账户操作", { tag: ["@mock-ui", "@v-me"] }, async ({ page }) => {
      const profileResponse = page.waitForResponse("**/api/auth/me");
      await page.goto("/");
      const { employee_code: employeeCode } = await (await profileResponse).json();
      const nav = page.getByRole("navigation", { name: "主导航" });
      const mine = nav.getByRole("button", { name: "我的", exact: true });
      const main = page.getByRole("main");
      const identity = main.getByLabel("个人名片");
      const menu = main.getByRole("navigation", { name: "个人与业务入口" });
      const signout = main.getByRole("button", { name: "退出登录" });
      const header = page.locator(".topbar");
      const backToAccount = header.getByRole("button", { name: "返回用户中心", exact: true });
      const backToMine = header.getByRole("button", { name: "返回我的", exact: true });
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await expect(mine).toBeInViewport();
        await expect(header.getByRole("button", { name: "用户中心" })).toBeHidden();
        await expect(header.getByRole("button", { name: "退出登录" })).toBeHidden();
        await mine.tap();
        await expect(page).toHaveURL(/#\/me$/);
        await expect(identity.getByText(employeeCode, { exact: true })).toBeVisible();
        await expect(menu.getByRole("link")).toHaveText(["用户中心", "经营中心", "设置"]);
        await expect.poll(async () => {
          const [links, button] = await Promise.all([menu.boundingBox(), signout.boundingBox()]);
          return links && button ? button.y - links.y - links.height : 0;
        }).toBeGreaterThanOrEqual(8);
        const userCenter = menu.getByRole("link", { name: "用户中心", exact: true });
        await expect(userCenter).toBeVisible();
        const versionInfo = main.getByLabel("版本与开发团队");
        await expect(versionInfo).toContainText(/V\d+\.\d+\.\d+ @宜游轩技术团队/);
        await expect(versionInfo).toHaveCSS("text-align", "center");
        if (viewport.height <= 500) {
          await expect.poll(async () => page.evaluate(() => {
            document.body.scrollTop = document.body.scrollHeight;
            window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
            const footer = document.querySelector(".h5-profile__footer");
            const nav = document.querySelector(".sidebar");
            return footer && nav ? footer.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top : false;
          })).toBe(true);
        }
        const footerBox = await versionInfo.boundingBox();
        const navBox = await nav.boundingBox();
        expect(footerBox).not.toBeNull();
        expect(navBox).not.toBeNull();
        expect(Math.abs(footerBox!.x + footerBox!.width / 2 - viewport.width / 2)).toBeLessThan(2);
        expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(navBox!.y);
        await expect(mine).toHaveAttribute("aria-current", "page");
        await expect(main.getByRole("heading", { name: "我的", exact: true })).toHaveCount(0);
        await expect(main.getByText("账号信息", { exact: true })).toBeHidden();
        await expect(main.getByLabel("新密码", { exact: true })).toBeHidden();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await signout.tap();
        await expect(page.getByText("退出后需要重新登录才能继续操作。")).toBeVisible();
        await page.getByRole("button", { name: /^取\s*消$/ }).tap();
        await expect(page).toHaveURL(/#\/me$/);
        await userCenter.tap();
        await expect(page).toHaveURL(/#\/me\/account$/);
        await expect(nav).toBeHidden();
        await expect(backToMine).toBeInViewport();
        const accountTitle = header.getByRole("heading", { name: "用户中心", exact: true });
        await expect(accountTitle).toBeVisible();
        await expect(main.getByRole("heading", { name: "用户中心", exact: true })).toHaveCount(0);
        const brand = header.locator(".topbar__brand");
        await expect(brand).toContainText("宜游轩");
        const mark = brand.locator(".app-brand__mark");
        const hitArea = (await backToMine.boundingBox())!;
        const arrow = backToMine.locator(".anticon");
        const arrowBox = (await arrow.boundingBox())!;
        const markBox = (await mark.boundingBox())!;
        expect(hitArea.width).toBeGreaterThanOrEqual(44);
        expect(hitArea.height).toBeGreaterThanOrEqual(44);
        expect([markBox.width, markBox.height]).toEqual([24, 24]);
        const titleBox = (await accountTitle.boundingBox())!;
        const brandBox = (await brand.boundingBox())!;
        expect(brandBox.x - titleBox.x - titleBox.width).toBeGreaterThanOrEqual(16);
        const markCenter = markBox.y + markBox.height / 2;
        expect(arrowBox.y + arrowBox.height / 2).toBeCloseTo(markCenter, 0);
        expect(titleBox.y + titleBox.height / 2).toBeCloseTo(markCenter, 0);
        expect(titleBox.x - arrowBox.x - arrowBox.width).toBeCloseTo(8, 0);
        expect(viewport.width - brandBox.x - brandBox.width).toBeLessThanOrEqual(16);
        for (const element of [backToMine, arrow, accountTitle, brand, mark]) {
          await expect(element).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          await expect(element).toHaveCSS("background-image", "none");
          await expect(element).toHaveCSS("box-shadow", "none");
        }
        const scene = await header.evaluate(el => {
          const style = getComputedStyle(el, "::after");
          return { image: style.backgroundImage, width: parseFloat(style.width) };
        });
        expect(scene.image).toContain("url(");
        expect(scene.width).toBeCloseTo(viewport.width, 0);
        await expect(main.getByText("账号信息", { exact: true })).toBeVisible();
        await expect(main.getByLabel("更改用户名", { exact: true })).toBeHidden();
        await expect(main.getByLabel("新密码", { exact: true })).toBeHidden();

        await main.getByRole("link", { name: "修改密码", exact: true }).tap();
        await expect(page).toHaveURL(/#\/me\/account\/password$/);
        await expect(header.getByRole("heading", { name: "修改密码", exact: true })).toBeVisible();
        await expect(brand).toBeInViewport();
        await expect(main.getByLabel("新密码", { exact: true })).toBeVisible();
        await expect(main.getByLabel("更改用户名", { exact: true })).toBeHidden();
        await page.reload();
        await expect(main.getByLabel("确认新密码", { exact: true })).toBeVisible();
        await expect(nav).toBeHidden();
        await page.goBack();
        await expect(page).toHaveURL(/#\/me\/account$/);
        await page.goForward();
        await expect(main.getByLabel("新密码", { exact: true })).toBeVisible();
        await backToAccount.tap();
        await expect(page).toHaveURL(/#\/me\/account$/);
        await main.getByRole("link", { name: "修改用户名", exact: true }).tap();
        await expect(page).toHaveURL(/#\/me\/account\/username$/);
        await expect(main.getByLabel("更改用户名", { exact: true })).toBeVisible();
        await expect(main.getByLabel("新密码", { exact: true })).toBeHidden();
        await page.goBack();
        // 圆底移除后，图标左侧的透明热区仍然可用。
        await backToMine.tap({ position: { x: 4, y: 22 } });
        await expect(page).toHaveURL(/#\/me$/);
        await expect(mine).toBeInViewport();
      }
      await expect(main.getByRole("link", { name: "设置", exact: true })).toBeVisible();
      await main.getByRole("link", { name: "经营中心", exact: true }).tap();
      await expect(page).toHaveURL(/#\/operations/);
      await page.goto("about:blank");
      await page.goto("/#/me/account/password");
      await expect(main.getByLabel("新密码", { exact: true })).toBeVisible();
      await expect(nav).toBeHidden();
      await backToAccount.tap();
      await expect(page).toHaveURL(/#\/me\/account$/);
      await backToMine.tap();
      await expect(page).toHaveURL(/#\/me$/);
      await expect(mine).toBeInViewport();

      const employee = {
        id: 91, role: "EMPLOYEE", username: "13800001234", employee_code: "yy091", permissions: ["account.self", "customer.read"],
        display_name: "华南业务组客户服务专员", role_name: "自定义分期与客户服务协同经办人",
      };
      await page.route("**/api/auth/me", route => route.fulfill({ json: employee }));
      await page.setViewportSize({ width: 320, height: 667 });
      await page.reload();
      await expect(identity.getByText(employee.employee_code, { exact: true })).toBeVisible();
      await expect(identity).not.toContainText("员工号");
      await expect(identity).not.toContainText(employee.username);
      await expect(identity.getByText(employee.display_name, { exact: true })).toBeVisible();
      await expect(identity.getByText(employee.role_name, { exact: true })).toBeVisible();
      await expect(menu.getByRole("link")).toHaveText(["用户中心", "设置"]);
      await expect.poll(() => identity.evaluate(card =>
        card.scrollWidth <= card.clientWidth + 1 && card.getBoundingClientRect().right <= innerWidth
      )).toBe(true);
    });

    test("手机审计按实际状态显示资金账户启用记录", { tag: ["@mock-ui", "@v-settings-audit"] }, async ({ page }) => {
      await page.route("**/api/audit-logs?*", (route) => route.fulfill({ json: { total: 2, items: [{
        id: 1, action: "POOL_DISABLE", entity_type: "Pool", entity_id: "1", actor: "admin",
        occurred_at: "2026-12-06T10:00:00", before: { status: "DISABLED" }, after: { status: "ACTIVE" },
      }, {
        id: 2, action: "ORDER_DELETE", entity_type: "order", entity_id: "2", actor: "admin",
        occurred_at: "2026-12-06T10:00:00",
      }] } }));
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/settings/audit");
        await expect(page.getByText("启用资金账户", { exact: true })).toBeVisible();
        await expect(page.getByText("删除订单", { exact: true })).toBeVisible();
      }
    });

    test("手机审计可按配置中心分组筛选客户和合作方", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-audit"] }, async ({ page }) => {
      await page.route("**/api/audit-logs/entity-types", (route) => route.fulfill({ json: { items: ["Pool", "legacy_stock"] } }));
      await page.route("**/api/audit-logs/actions", (route) => route.fulfill({ json: { items: ["ORDER_CREATE", "ROUTE_UPDATE"] } }));
      await page.route("**/api/audit-logs?*", route => {
        const query = new URL(route.request().url()).searchParams;
        const items = query.get("entity_types") === "Pool,pool" ? [{
          id: 1, entity_type: "Pool", entity_id: "1", action: "POOL_CREATE", actor: "admin",
          occurred_at: "2026-12-06T10:00:00", before: null, after: { status: "ACTIVE" },
        }] : [];
        return route.fulfill({ json: { items, total: items.length } });
      });
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        await page.goto("/#/settings/audit");
        await page.reload();
        await page.getByRole("button", { name: "筛选", exact: true }).tap();
        const select = page.locator(".audit-config-item-select .ant-select-selector");
        await select.tap();
        await expect(page.getByText("业务分类", { exact: true })).toBeVisible();
        const customerRequest = page.waitForRequest((request) => request.url().includes("/api/audit-logs?")
          && new URL(request.url()).searchParams.get("option_set_codes") === "CUSTOMER_SOURCE,LEAD_TYPE"
          && new URL(request.url()).searchParams.get("option_field_scopes") === "CUSTOMER");
        await page.getByText("客户建档", { exact: true }).tap();
        await customerRequest;
        await select.tap();
        const counterpartyRequest = page.waitForRequest((request) => request.url().includes("/api/audit-logs?")
          && new URL(request.url()).searchParams.get("option_set_codes") === "SUPPLIER_SOURCE,COUNTERPARTY_TYPE");
        await page.getByText("合作方建档", { exact: true }).tap();
        await counterpartyRequest;
        await page.locator(".audit-entity-type-select .ant-select-selector").tap();
        const accountResponse = page.waitForResponse((response) => response.url().includes("/api/audit-logs?")
          && new URL(response.url()).searchParams.get("entity_types") === "Pool,pool");
        const entityListId = await page.getByRole("combobox", { name: "审计对象类型" }).getAttribute("aria-controls");
        await page.locator(`[id^="${entityListId}_"]`).getByText("资金账户", { exact: true }).tap();
        expect((await accountResponse).status()).toBe(200);
        const accountRow = page.getByRole("row").filter({ hasText: "新建资金账户" }).first();
        await expect(accountRow).toBeVisible();
        await accountRow.getByRole("button", { name: "更多字段" }).tap();
        await expect(accountRow.locator('[data-field-key="entity_type"] dd')).toHaveText("资金账户");
        await page.locator(".audit-entity-type-select .ant-select-selector").tap();
        const legacyResponse = page.waitForResponse((response) => response.url().includes("/api/audit-logs?")
          && new URL(response.url()).searchParams.get("entity_type") === "legacy_stock");
        await page.getByText("legacy_stock", { exact: true }).tap();
        expect((await legacyResponse).status()).toBe(200);
        if (viewport.width === 390) {
          await page.locator(".audit-action-select .ant-select-selector").tap();
          const actionResponse = page.waitForResponse((response) => response.url().includes("/api/audit-logs?")
            && new URL(response.url()).searchParams.get("action") === "ORDER_CREATE");
          await page.locator(".ant-select-item-option-content").getByText("新建订单", { exact: true }).tap();
          expect((await actionResponse).status()).toBe(200);
        }
      }
    });

    test("手机订单下拉选中态随主题切换，多选长标签可换行和单独删除", { tag: ["@mock-ui", "@v-business-orders"] }, async ({ page }) => {
      const longName = "长姓名测试员工ABCDEFGHIJKLMN";
      await page.route("**/api/users/options*", route => route.fulfill({ json: [
        { id: 91001, display_name: longName, status: "ACTIVE" },
        { id: 91002, display_name: "第二位员工", status: "ACTIVE" },
      ] }));
      await page.goto("/#/business/ledger");
      for (const [theme, width, height] of [["light", 320, 667], ["dark", 844, 390]] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(mode => localStorage.setItem("heijin-theme-mode", mode), theme);
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const panel = page.getByRole("tabpanel", { name: "订单台账" });
        await panel.getByRole("button", { name: /^筛选/ }).tap();
        const popup = page.locator(".ui-select-pop:visible");
        const select = (name: string) => panel.locator(".ant-select").filter({ has: page.getByRole("combobox", { name }) });
        const openFilter = async (name: string) => {
          const field = select(name);
          await field.evaluate(el => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
          await field.locator(".ant-select-selector").tap();
          await expect(field.getByRole("combobox")).toHaveAttribute("aria-expanded", "true");
          return field;
        };
        const status = await openFilter("分润状态筛选");
        const selected = popup.getByRole("option", { selected: true });
        await expect(selected).toHaveCSS("font-weight", "650");
        await popup.getByRole("option", { name: "未分润", exact: true }).tap();
        await expect(popup).toHaveCount(0);

        await expect(status).toContainText("未分润");
        const multi = await openFilter("入库负责人筛选");
        const option = popup.getByRole("option", { name: longName });
        await option.tap();
        await expect(option).toHaveAttribute("aria-selected", "true");
        await expect(option).toHaveCSS("font-weight", "650");
        await popup.getByRole("option", { name: "第二位员工" }).tap();
        await multi.getByRole("combobox").press("Escape");
        await expect(popup).toHaveCount(0);
        const tags = multi.locator(".ant-select-selection-item");
        await expect(tags).toHaveCount(2);
        const tag = tags.filter({ hasText: longName });
        await expect(tag.locator(".ant-select-selection-item-remove")).toHaveCSS("width", "24px");
        await expect.poll(() => tag.evaluate(el => {
          const text = el.querySelector(".ant-select-selection-item-content")!;
          const box = el.closest(".ant-select-selector")!.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return text.scrollWidth <= text.clientWidth + 1 && text.scrollHeight <= text.clientHeight + 1
            && rect.left >= box.left && rect.right <= box.right && box.right <= innerWidth + 1;
        })).toBe(true);
        await tag.locator(".ant-select-selection-item-remove").tap();
        await expect(tags).toHaveCount(1);
        await expect(tags).toHaveText("第二位员工");
      }
    });

    test("手机单选、复选和开关随主题统一选中颜色，查看模式不能切换", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-appearance"] }, async ({ page }) => {
      const main = page.getByRole("main");
      for (const [theme, width, height] of [["深色", 320, 667], ["浅色", 844, 390]] as const) {
        await page.setViewportSize({ width, height });
        await page.goto("/#/settings/appearance");
        const radio = main.getByRole("radio", { name: theme, exact: true });
        await radio.tap();
        await expect(radio).toBeChecked();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "深色" ? "dark" : "light");
        const primary = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = "var(--color-primary)";
          document.body.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        });
        await expect(main.locator(".theme-options .ant-radio-checked .ant-radio-inner")).toHaveCSS("background-color", primary);

        await page.goto("/#/settings/config-center/field/list-columns");
        const keys = main.getByRole("checkbox", { name: "查看字段键" });
        await keys.check();
        const label = main.locator(".ant-checkbox-wrapper").filter({ hasText: "查看字段键" });
        await expect(label.locator(".ant-checkbox-inner")).toHaveCSS("background-color", primary);
        expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(36);
        await keys.uncheck();
        await expect(keys).not.toBeChecked();

        await page.goto("/#/settings/config-center/preferences/business-reminders");
        const toggle = main.getByRole("switch").first();
        await expect(toggle).toBeDisabled();
        await main.getByRole("button", { name: "编辑", exact: true }).tap();
        await expect(toggle).toBeEnabled();
        if (await toggle.isChecked()) await toggle.tap();
        await expect(toggle).not.toBeChecked();
        await toggle.tap();
        await expect(toggle).toBeChecked();
        await expect(toggle).toHaveCSS("background-color", primary);
      }
    });

    test("手机设置逐级进入外观和业务提醒，刷新后可以返回上级", { tag: ["@mock-ui", "@v-me", "@v-settings-config", "@v-settings-appearance", "@v-workbench-messages"] }, async ({ page }) => {
      await page.goto("/#/me");
      const main = page.getByRole("main");
      const header = page.locator(".topbar");
      const nav = page.getByRole("navigation", { name: "主导航" });
      await main.getByRole("link", { name: "设置", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings$/);
      await expect(nav).toBeHidden();
      await main.getByRole("link", { name: "外观", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/appearance$/);
      await expect(main.getByRole("radiogroup", { name: "界面主题" })).toBeVisible();
      await header.getByRole("button", { name: "返回设置", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings$/);

      await main.getByRole("link", { name: "配置中心", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/config-center$/);
      await expect(main.getByRole("link", { name: "消息通知", exact: true })).toBeHidden();
      await main.getByRole("link", { name: "工作台与偏好", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/config-center\/preferences$/);
      await expect(main.getByRole("button", { name: "保存配置", exact: true })).toBeHidden();
      await main.getByRole("link", { name: "消息通知", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/config-center\/preferences\/business-reminders$/);
      await main.getByRole("button", { name: "编辑", exact: true }).tap();
      await expect(main.getByRole("button", { name: "保存配置", exact: true })).toBeVisible();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.reload();
      await main.getByRole("button", { name: "编辑", exact: true }).tap();
      await expect(main.getByRole("button", { name: "保存配置", exact: true })).toBeVisible();
      await expect(nav).toBeHidden();
      await expect(header.getByRole("heading", { name: "消息通知", exact: true })).toBeVisible();
      await header.getByRole("button", { name: "返回工作台与偏好", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/config-center\/preferences$/);
      await header.getByRole("button", { name: "返回配置中心", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/config-center$/);
      await header.getByRole("button", { name: "返回设置", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings$/);
      await header.getByRole("button", { name: "返回我的", exact: true }).tap();
      await expect(page).toHaveURL(/#\/me$/);
      await expect(nav.getByRole("button", { name: "我的", exact: true })).toBeInViewport();
      await main.getByRole("link", { name: "经营中心", exact: true }).tap();
      await expect(page).toHaveURL(/#\/operations$/);
      await expect(nav).toBeHidden();
      await page.getByRole("button", { name: "返回我的", exact: true }).tap();
      await expect(nav.getByRole("button", { name: "我的", exact: true })).toHaveAttribute("aria-current", "page");
    });

    test("手机设置可查看当前版本和已发布记录", { tag: ["@mock-ui", "@v-me", "@v-settings-version"] }, async ({ page }) => {
      await page.goto("/#/me");
      const main = page.getByRole("main");
      await main.getByRole("link", { name: "设置", exact: true }).tap();
      await main.getByRole("link", { name: "版本记录", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings\/version-history$/);
      const current = main.getByRole("region", { name: "当前版本" });
      await expect(current).toContainText("ERP 系统");
      await expect(current).toContainText("H5 手机端");
      await expect(main.getByRole("heading", { name: "发布记录", exact: true })).toBeVisible();
      const pending = main.getByText("当前版本的发布记录尚未确认", { exact: true });
      if (await pending.isVisible()) {
        await expect(main.getByText("最近发布", { exact: true })).toHaveCount(0);
      } else {
        await expect(main.getByText("最近发布", { exact: true })).toBeVisible();
      }
      const list = main.locator(".version-history__list");
      const first = list.locator("[aria-expanded]").first();
      await expect(first).toHaveAttribute("aria-expanded", "false");
      await expect(list.locator('[aria-expanded="true"]')).toHaveCount(0);
      await first.tap();
      await expect(list.locator(".version-history__details li").first()).toBeVisible();
      await first.tap();
      await expect(first).toHaveAttribute("aria-expanded", "false");
      await page.locator(".topbar").getByRole("button", { name: "返回设置", exact: true }).tap();
      await expect(page).toHaveURL(/#\/settings$/);
    });
  });

  test("电脑和手机查看催收历史并登记承诺还款", { tag: ["@mock-ui", "@v-business-installments"] }, async ({ page }) => {
    const rows: Record<string, unknown>[] = [];
    await page.route("**/api/installments/5/followups", route => {
      if (route.request().method() === "POST") {
        const input = route.request().postDataJSON();
        expect(route.request().headers()["idempotency-key"]).toBeTruthy();
        expect(input.previous_id).toBe(rows.length || null);
        const row = { ...input, fulfillment: { status: "待履约", paid: "0.00", remaining: "99.80", late: false },
          id: rows.length + 1, employee: "林清远", created_at: "2026-12-26T10:10:00" };
        rows.unshift(row);
        return route.fulfill({ status: 201, json: row });
      }
      return route.fulfill({ json: rows.map(row => ({
        ...row, fulfillment: { status: "无需催收", paid: "0.00", remaining: "0.00", late: false },
      })) });
    });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/business/collections");
      await page.getByRole("button", { name: "HS0011-FQ", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: /合约详情/ });
      await dialog.getByText("催收跟进", { exact: true }).click();
      if (width === 390) {
        await expect(dialog.getByText("电话确认1440")).toBeVisible();
        await expect(dialog.getByText("无需催收")).toBeVisible();
        await expect(dialog.locator(".contract-followups__progress")).not.toContainText("待催收");
      }
      await dialog.getByText("登记跟进", { exact: true }).click();
      const form = dialog.locator(".contract-followups__form");
      await form.locator(".ant-select").first().click();
      await page.getByText("承诺还款", { exact: true }).last().click();
      await form.getByLabel("承诺还款日期").fill("2030-12-29");
      await form.getByLabel("承诺还款日期").press("Enter");
      await form.getByLabel("承诺金额").fill("99.80");
      await form.locator('input[type="datetime-local"]').fill("2030-12-28T10:00");
      await form.getByLabel("沟通备注").fill("电话确认" + width);
      expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await form.getByText("保存跟进").click();
      const latest = dialog.locator(".contract-followups article").first();
      await expect(latest).toContainText("电话确认" + width);
      await expect(latest).toContainText("2030-12-29");
      await expect(latest).toContainText("99.80");
      await expect(latest).toContainText("2030-12-28");
      await expect(latest).toContainText("待履约");
      await expect(latest.locator(".contract-followups__progress")).toContainText("99.80");
      await page.goto("about:blank");
    }
  });

  test("电脑和手机失约后重新约期只转入待催收余额", { tag: ["@mock-ui", "@v-business-installments"] }, async ({ page }) => {
    let saved = false;
    let posts = 0;
    const source = { id: 57, employee: "林清远", created_at: "2026-11-01T10:00:00", result: "承诺还款",
      promised_on: "2026-11-09", promised_amount: "100.00", note: "第一次电话确认" };
    const renewed = { ...source, id: 58, rescheduled_from: 57, promised_amount: "69.90", promised_on: "2030-12-29",
      note: "客户重新确认", fulfillment: { status: "待履约", remaining: "69.90", paid: "0.00", late: false } };
    await page.route("**/api/installments/5/followups", route => {
      if (route.request().method() === "POST") {
        posts++;
        expect(route.request().postDataJSON()).toMatchObject({
          result: "承诺还款", previous_id: 57, rescheduled_from: 57, promised_amount: "69.90",
          promised_on: "2030-12-29", note: "客户重新确认",
        });
        saved = true;
        return route.fulfill({ status: 201, json: renewed });
      }
      return route.fulfill({ json: [...(saved ? [renewed] : []), { ...source, fulfillment: {
        status: saved ? "已重新约期" : "已失约", paid: "30.10", remaining: saved ? "0.00" : "69.90", late: false,
      } }] });
    });
    for (const width of [1440, 390]) {
      saved = false;
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/business/collections");
      await page.getByRole("button", { name: "HS0011-FQ", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: /合约详情/ });
      await dialog.getByText("催收跟进", { exact: true }).click();
      const button = dialog.getByRole("button", { name: "重新约期", exact: true });
      await button.click();
      const form = dialog.locator(".contract-followups__form");
      await expect(form.getByLabel("承诺金额")).toBeDisabled();
      await expect(form).toContainText("69.90");
      const date = form.getByLabel("新承诺日期");
      await date.click();
      await date.fill("2030-12-29");
      await date.press("Enter");
      await form.getByLabel("沟通备注").fill("客户重新确认");
      expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await form.getByText("确认重新约期").click();
      await expect(dialog.getByText("已失约 · 已重新约期")).toBeVisible();
      await expect(dialog.getByText("待履约", { exact: true })).toBeVisible();
      await expect(dialog.locator(".contract-followups article").last()).toContainText("30.10");
      await expect(button).toHaveCount(0);
      await page.goto("about:blank");
    }
    expect(posts).toBe(2);
  });

  test("电脑和手机回款提醒切换期次范围并保留金额", { tag: ["@mock-ui", "@v-business-installments"] }, async ({ page }) => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/business/collections");
      for (const [label, status] of [["今日应收", "DUE_TODAY"], ["未来3天到期", "DUE_SOON"], ["逾期合约", "OVERDUE"]]) {
        const card = page.locator(".ui-stat").filter({ hasText: label });
        await expect(card).toContainText(status === "OVERDUE" ? "200.00" : "0.00");
        expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        const request = page.waitForRequest(req => {
          const url = new URL(req.url());
          return url.pathname === "/api/installments" && url.searchParams.get("status") === status;
        });
        await card.click();
        await request;
      }
      await page.route("**/api/notifications/inbox?*", route => route.fulfill({ json: {
        items: [{ id: 31, notification_type: width === 390 ? "INSTALLMENT_MISSED" : "INSTALLMENT_FOLLOWUP",
          title: "分期提醒", message: "订单 HS0011 · 合约 HS0011-FQ · 第 1 期 · 待还 200.00",
          entity_type: "installment_schedule", entity_id: "31", created_at: "2026-12-01T09:00:00", read_at: "2026-12-01T10:00:00" }],
        next_cursor: null,
      } }));
      await page.goto("/#/workbench");
      await page.getByRole("region", { name: "我的消息", exact: true }).getByText(/合约 HS0011-FQ/).first().click();
      const filtered = page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === "/api/installments" && url.searchParams.get("keyword") === "HS0011-FQ"
          && !url.searchParams.has("contract_type")
          && !url.searchParams.has("status") && !url.searchParams.has("trade_date_from");
      });
      await page.getByText("查看分期合约", { exact: true }).click();
      await filtered;
      await expect(page.getByPlaceholder("合约编号或订单编号")).toHaveValue("HS0011-FQ");
      await page.goto("about:blank");
    }
  });

  test("电脑和手机库存日期快捷选择只改变当前列表，清空日期保留搜索", { tag: ["@mock-ui", "@v-workbench-overview", "@v-business-inventory"] }, async ({ page }) => {
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/#/business/inventory");
      if (width === 320) {
        await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "dark"));
        await page.reload();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      }
      const inventory = page.getByRole("tabpanel", { name: "库存中心", exact: true });
      const search = inventory.getByRole("searchbox", { name: "搜索库存账号" });
      await search.fill("HS0001");
      if (width === 320) {
        await expect(inventory.locator(".ui-toolbar-presets")).toHaveCount(0);
        await expect(inventory.getByPlaceholder("开始日期")).toHaveCount(0);
        await inventory.getByRole("button", { name: /^筛选/ }).click();
      }
      const date = inventory.getByPlaceholder("开始日期");
      const presets = inventory.locator(".ui-toolbar-presets");
      const current = presets.getByRole("button", { name: "本期" });
      const previous = presets.getByRole("button", { name: "上期" });
      const all = presets.getByRole("button", { name: "全部" });
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await current.click();
      await expect(current).toHaveAttribute("aria-pressed", "true");
      await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      const start = await date.inputValue();
      await previous.click();
      await expect(previous).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => {
        const value = await date.inputValue();
        return /^\d{4}-\d{2}-\d{2}$/.test(value) && value < start;
      }, { message: "上期开始日期应早于本期，等待日期框同步选中值" }).toBe(true);
      await expect.poll(() => inventory.locator(".ant-picker-range, .ui-period-shortcut").evaluateAll(nodes =>
        nodes.length === 4 && nodes.every(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.height >= 24;
        }))).toBe(true);
      await all.click();
      await expect(date).toHaveValue("");
      await expect(search).toHaveValue("HS0001");
      await page.goto("/#/workbench");
      const overview = page.locator(".workbench-overview:visible");
      const workbenchCurrent = overview.getByRole("button", { name: "本期", exact: true });
      if (width === 320) {
        await expect(workbenchCurrent).toBeHidden();
        await expect(overview.getByPlaceholder("开始日期")).toHaveCount(0);
        await overview.getByRole("button", { name: /^筛选/ }).click();
        await expect(overview.locator(".ui-filter-bar").getByPlaceholder("开始日期")).toBeVisible();
        await expect(overview.locator(".ui-filter-bar .ui-toolbar-presets")).toHaveCount(1);
      }
      await expect(workbenchCurrent).toHaveAttribute("aria-pressed", "true");
    }
  });

  test("手机和电脑可在客户、合作方和需求详情复制编号", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty", "@v-customers-leads"] }, async ({ page, browserName }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem("heijin-theme-mode", "black"));
    const { customer, party, lead } = uiContacts;
    const records = [
      { tab: "客户档案", search: "搜索客户", code: customer.customer_no, label: "客户编号" },
      { tab: /合作方/, search: "搜索合作方", code: party.counterparty_no, label: "合作方编号" },
      { tab: "客户需求池", search: "搜索客户需求", code: lead.lead_no, label: "需求编号" },
    ];
    if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const record of records) {
        await test.step(width + " " + record.label, async () => {
          await page.goto("/#/customers");
          if (width > 640) await page.reload();
          await page.getByRole("tab", { name: record.tab }).click({ timeout: 10000 });
          const search = page.getByRole("searchbox", { name: record.search, exact: true });
          await search.fill(record.code);
          await search.press("Enter");
          const copy = page.getByRole("button", { name: "复制" + record.label, exact: true });
          await expect(copy).toHaveCount(0);
          if (record.label === "客户编号") {
            await expect(page.getByText(record.code, { exact: true }).first()).toBeVisible();
            await page.screenshot({ path: testInfo.outputPath(`tech-black-customers-${width}.png`), animations: "disabled" });
          }
          if (width === 390) {
            await page.getByRole("button").filter({ hasText: record.code }).click();
          } else if (record.label === "需求编号") {
            await page.getByRole("row").filter({ hasText: record.code }).getByRole("button", { name: /expand|展开/i }).click();
          } else {
            await page.getByRole("link", { name: record.code, exact: true }).click();
          }
          await expect(copy).toHaveCSS("width", "24px");
          if (width === 390) {
            await expect(page.getByRole("tab", { name: record.tab })).toBeHidden();
            const actions = page.locator(".h5-customer-detail .h5-drilldown-page__actions button:visible");
            if (record.label !== "需求编号") {
              await expect(actions).toHaveText(["操作"]);
              await actions.click();
              await expect(page.getByRole("menuitem")).toHaveText(["编辑", "合并", "拉黑"]);
              await page.getByRole("menuitem", { name: "拉黑" }).click();
              const confirm = page.getByRole("dialog", { name: /拉黑该/ });
              await confirm.getByRole("button", { name: "取消" }).click();
              await expect(confirm).toBeHidden();
              await expect(page.getByRole("region", { name: /详情/ }).getByText("正常", { exact: true })).toBeVisible();
            } else {
              await expect.poll(() => actions.count()).toBeGreaterThanOrEqual(2);
            }
            await expect.poll(() => actions.evaluateAll(buttons => {
              const boxes = buttons.map(button => button.getBoundingClientRect());
              return boxes.length > 0 && boxes.every((box, i) =>
                box.height >= 36 && box.width >= 52 && (!i || box.left - boxes[i - 1].right >= 8));
            }), { message: record.label + " 顶部操作有足够的触控间距" }).toBe(true);
          }
          if (record.label === "客户编号") {
            if (width === 390) {
              for (const phoneWidth of [320, 390]) {
                await page.setViewportSize({ width: phoneWidth, height: 844 });
                await expect.poll(() => copy.evaluate(button => {
                  const range = document.createRange();
                  range.selectNodeContents(button.previousElementSibling!);
                  const [line, ...extraLines] = Array.from(range.getClientRects());
                  const cell = button.closest("td")!.getBoundingClientRect();
                  const table = button.closest("table")!.getBoundingClientRect();
                  const icon = button.getBoundingClientRect();
                  return Boolean(line && !extraLines.length && line.right <= icon.left + 1 &&
                    icon.right <= cell.right + 1 && table.right <= innerWidth + 1);
                })).toBe(true);
              }
            }
            await page.screenshot({ path: testInfo.outputPath(`tech-black-customer-detail-${width}.png`), animations: "disabled" });
          }
          if (browserName === "chromium") {
            await page.evaluate(() => navigator.clipboard.writeText(""));
            await copy.click();
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(record.code);
          }
        });
      }
    }
  });

  test("电脑端业务字典打开编辑时聚焦首个文本框，按 Esc 返回编辑按钮", { tag: ["@mock-ui", "@v-settings-dictionary"] }, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/#/settings");
    const dictionary = page.getByRole("tabpanel", { name: "业务字典" });
    const edit = dictionary.getByRole("button", { name: "编辑", exact: true });
    await edit.click();
    const editor = page.getByRole("dialog", { name: "编辑业务字典说明" });
    await expect(editor.getByRole("textbox").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(edit).toBeFocused();
  });

  test("电脑端审计按配置中心筛选客户建档", { tag: ["@mock-ui", "@v-settings-config", "@v-settings-audit"] }, async ({ page }) => {
    await page.goto("/#/settings");
    await expect(page.getByRole("heading", { name: "业务分类口径" })).toBeVisible();
    const audit = page.getByRole("tab", { name: "审计记录", exact: true });
    await audit.scrollIntoViewIfNeeded();
    await audit.click();
    await expect(audit).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "审计记录", exact: true })).toBeVisible();
    await page.locator(".audit-config-item-select .ant-select-selector").click();
    await expect(page.getByText("业务分类", { exact: true })).toBeVisible();
    const response = page.waitForResponse((item) => item.url().includes("/api/audit-logs?")
      && new URL(item.url()).searchParams.get("option_field_scopes") === "CUSTOMER");
    await page.getByText("客户建档", { exact: true }).click();
    expect((await response).status()).toBe(200);
  });

  test("紧凑宽度下业务页内容不被导航行的剩余高度推下去", { tag: ["@mock-ui", "@v-business-inventory", "@v-business-orders", "@v-finance-overview", "@v-operations-daily", "@v-operations-overview", "@v-customers-profiles"] }, async ({ page }) => {
    // 1904px Retina 截图对应约 952 CSS px；此时 AppShell 会切换为顶部横向导航。
    await page.setViewportSize({ width: 952, height: 704 });

    for (const path of ["/#/business/ledger", "/#/customers", "/#/funds", "/#/operations"]) {
      await page.goto(path);
      await expect(page.locator(".topbar")).toBeVisible();

      const gap = await page.evaluate(() => {
        const sidebar = document.querySelector<HTMLElement>(".sidebar");
        const main = document.querySelector<HTMLElement>(".main");
        if (!sidebar || !main) return Number.POSITIVE_INFINITY;
        return main.getBoundingClientRect().top - sidebar.getBoundingClientRect().bottom;
      });

      expect(gap, `${path} 的导航与内容之间出现悬空间距`).toBeLessThanOrEqual(1);
    }
  });

  test("回收页响应式表单：五种视口下弹窗可用且不溢出", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
    for (const { columns, ...viewport } of [
      { width: 1920, height: 1080, columns: 4 },
      { width: 1440, height: 900, columns: 4 },
      { width: 900, height: 900, columns: 3 },
      // 768 是 max-width:767px 规则的上边界，覆盖 641–960 横栏区间与 767 断点的过渡带。
      { width: 768, height: 900, columns: 2 },
      { width: 390, height: 844, columns: 1 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.getByRole("button", { name: /自营·回收/ }).click();
      const modal = page.locator(".business-registration-modal .ant-modal").first();
      await expect(modal).toBeVisible();
      const form = modal.locator(".business-registration-form");
      await expect(form).toBeVisible();
      await waitStableGeometry(form);
      // 账号信息分区（旧 recovery-entry-fields 现由统一 account-section 承载）+ 资金明细分区均存在。
      await expect(modal.getByText("游戏账号信息")).toBeVisible();
      await expect(modal.getByText("资金明细")).toBeVisible();

      const passwordWidth = await form.evaluate((node) => node.querySelector<HTMLInputElement>("input#game_password")?.offsetWidth ?? 0);
      expect(passwordWidth).toBeGreaterThanOrEqual(viewport.width <= 900 ? 110 : 140);
      expect(await accountFieldColumns(modal), `账号字段列数（视口 ${viewport.width}px）`).toBe(columns);
      if (viewport.width > 640) {
        const geometry = await form.evaluate((node) => {
          const item = (id: string) => node.querySelector("#" + id)!.closest(".ant-form-item")!;
          const width = (id: string) => item(id).querySelector(".ant-form-item-control")!.getBoundingClientRect().width;
          return {
            widths: ["game_type", "channel_region", "recovery_price", "payment_pool_id"].map(width),
            channelHeight: item("channel_region").querySelector("label")!.getBoundingClientRect().height,
            noteWidth: width("game_account_note"),
          };
        });
        expect(Math.max(...geometry.widths) - Math.min(...geometry.widths)).toBeLessThanOrEqual(1);
        expect(geometry.channelHeight).toBeLessThanOrEqual(36);
        expect(geometry.noteWidth).toBeGreaterThan(geometry.widths[0]);
        const footer = modal.locator(".ant-modal-footer");
        const cancel = await footer.getByRole("button", { name: "取消" }).boundingBox();
        const create = await footer.getByRole("button", { name: "创建订单" }).boundingBox();
        expect(cancel?.y).toBe(create?.y);
        expect(cancel!.x + cancel!.width).toBeLessThan(create!.x);
        expect(create!.height).toBe(36);
      }
      // 弹窗整体不溢出视口、页面无横向滚动（表单内部个别多选框的固有最小宽度溢出属已知产品问题，单独跟踪）。
      const fit = await page.evaluate(() => ({
        pageScroll: document.documentElement.scrollWidth <= window.innerWidth + 1,
        modalFits: (() => {
          const m = document.querySelector<HTMLElement>(".business-registration-modal .ant-modal");
          if (!m) return true;
          const r = m.getBoundingClientRect();
          return r.left >= -1 && r.right <= window.innerWidth + 1;
        })(),
      }));
      expect(fit.pageScroll).toBe(true);
      expect(fit.modalFits).toBe(true);

      // 资金明细（旧 recovery-fees）：付款金额汇总行与「创建订单」可达，弹窗体可滚动以露出提交。
      const submit = modal.getByRole("button", { name: "创建订单" });
      const body = modal.locator(".ant-modal-body");
      const scrollable = await body.evaluate((node) => node.scrollHeight > node.clientHeight + 1);
      if (scrollable) {
        await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
        await expect.poll(() => body.evaluate((node) => node.scrollTop > 0)).toBe(true);
      }
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });

  test("回收页桌面弹窗可用普通鼠标拖动", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("button", { name: /自营·回收/ }).click();
    const modal = page.locator(".business-registration-modal .ant-modal").first();
    await expect(modal).toBeVisible();
    await waitStableGeometry(modal);
    const handle = page.locator(".resizable-modal__drag-handle");
    const point = await handle.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + 24, y: rect.top + rect.height / 2 };
    });

    // 基线必须在 pointerdown 之后、首次位移之前读：弹窗入场是「从窄到宽撑开」动画，
    // 撑开过程中重新居中会让 pointerdown 之前读的几何值与应用 startDrag 捕获的
    // initial 相差近百 px（实测 245.7 vs 147.6，终点 267.6 即 147.6+120）。
    // down 与首个 move 之间拖拽尚未激活（6px 阈值），此刻 rect == 应用的 initial。
    let before: { x: number; y: number } | null = null;
    await dragMouseSteps(
      page,
      point,
      { x: point.x + 200, y: point.y + 120 },
      12,
      async () => {
        before = await modal.evaluate((node) => {
          const r = node.getBoundingClientRect();
          return { x: r.x, y: r.y };
        });
      },
    );

    // 强信号：拖拽 handler 一旦激活必然把 modal 置为 fixed（ResizableModal.tsx startDrag）。
    expect(await modal.evaluate((node) => node.style.position)).toBe("fixed");
    const after = await modal.evaluate((node) => node.getBoundingClientRect().toJSON());
    // 全量套件负载下 headless 会把 pointermove 合并进 rAF，位移可能略缩水，故阈值留余量（拖拽 200/120）。
    expect(after.x).toBeGreaterThan(before!.x + 80);
    expect(after.y).toBeGreaterThan(before!.y + 60);
  });

  test("回收页桌面弹窗四角可缩放并触发列数回流", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("button", { name: /自营·回收/ }).click();
    const modal = page.locator(".business-registration-modal .ant-modal").first();
    await expect(modal).toBeVisible();
    await expect(page.locator(".resizable-modal__resize-handle--se")).toBeVisible();
    await waitStableGeometry(modal);
    // 入场动画期间 offsetWidth 可能仍是压缩态，拿它推算拖拽距离会把弹窗一路拖成窄版（实测全量跑时随机出现）。
    await expect
      .poll(() => modal.evaluate((node) => (node as HTMLElement).offsetWidth), { timeout: 8000 })
      .toBeGreaterThan(1000);
    // 分区保持上下排列，账号字段随分区内容宽度依次显示四、三、二、一列。
    for (const [targetWidth, expectCols] of [[1150, 4], [930, 3], [640, 2], [520, 1]] as const) {
      const handle = page.locator(".resizable-modal__resize-handle--se");
      // 全量负载下 headless 偶发把 pointerdown 落在 18px 角手柄「外侧」，退化成移动弹窗
      // （width 保持初始 1200），导致缩放断言失败。故最多重试 2 次：每次先等手柄几何稳定、
      // 用 hover 把指针精确压到手柄中心再按下拖拽，落点后校验 width 确实减小再继续。
      let resized = false;
      for (let attempt = 0; attempt < 2 && !resized; attempt += 1) {
        const beforeWidth = await modal.evaluate((node) => (node as HTMLElement).offsetWidth);
        await waitStableGeometry(modal);
        await waitStableGeometry(handle);
        const box = (await handle.boundingBox())!;
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await handle.hover();
        await dragMouseSteps(page, point, {
          x: point.x - (beforeWidth - targetWidth),
          y: point.y - 200,
        }, 16);
        const afterWidth = await modal.evaluate((node) => (node as HTMLElement).offsetWidth);
        resized = Math.abs(afterWidth - targetWidth) < 20;
      }
      expect(resized, "SE 角缩放未生效（width 未减小，疑似 pointerdown 未命中角手柄）").toBe(true);
      // 强信号：缩放后列数必须回落到该容器宽度对应的档位。
      await expect.poll(() => accountFieldColumns(modal), { timeout: 8000 }).toBe(expectCols);
    }
  });

  test("回收页桌面弹窗四边可缩放", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }) => {
    // 4 个方向各自开窗 + 等动画收敛 + 拖动，默认 30s 在全量负载下不够。
    test.slow();
    // 视口加高到 1200：拖「南」边向下增高时不会被 heightCeiling（视口高-32）钳死，保证高度确有增量。
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto("/");
    for (const [direction, deltaX, deltaY, dimension] of [
      ["e", -240, 0, "width"],
      ["w", 240, 0, "width"],
      ["s", 0, 240, "height"],
      ["n", 0, -240, "height"],
    ] as const) {
      await page.getByRole("button", { name: /自营·回收/ }).click();
      const modal = page.locator(".business-registration-modal .ant-modal").first();
      const handle = page.locator(`.resizable-modal__resize-handle--${direction}`);
      await expect(modal).toBeVisible();
      await expect(handle).toBeVisible();
      await waitStableGeometry(modal);
      await waitStableGeometry(handle);
      // 用 offsetWidth/offsetHeight（布局尺寸）：入场 scale 动画期间 getBoundingClientRect 会返回缩放后的假尺寸。
      // 高度经 --resizable-modal-height 内联变量生效（未拖过该变量为空，回退到实际像素高度）。
      const readSize = () => modal.evaluate((node) => {
        const el = node as HTMLElement;
        return {
          width: el.offsetWidth,
          heightVar: parseFloat(el.style.getPropertyValue("--resizable-modal-height")) || el.offsetHeight,
        };
      });
      const before = await readSize();
      const point = await handle.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await dragMouseSteps(page, point, { x: point.x + deltaX, y: point.y + deltaY }, 14);
      if (dimension === "width") {
        // 负载下 pointermove 会被合并、位移缩水，故拖拽距离取 240、阈值留余量（拖南/北边均增高窗口）。
        // 用 poll 等 resize 处理器把宽度真正写回，避免 mouse.up 后状态更新滞后导致偶发断言失败。
        await expect
          .poll(async () => (await readSize()).width, { timeout: 5000 })
          .toBeLessThan(before.width - 60);
      } else {
        // 高度经 --resizable-modal-height 变量生效：拖南边向下、拖北边向上都会把窗口拉高，故两方向均增高。
        // 同样用 poll 等变量落地，消除全量负载下「拖完即读、变量尚未应用」的 flake。
        await expect
          .poll(async () => (await readSize()).heightVar, { timeout: 5000 })
          .toBeGreaterThan(before.heightVar + 60);
      }
      // 关闭后重新挂载弹窗，下一方向从初始尺寸开始，无需整页重新加载。
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
    }
  });

  test("登录页 desktop", { tag: ["@mock-ui", "@v-login", "@v-business-orders"] }, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "退出登录" }).click();
    // 顶栏「退出登录」包在 Popconfirm 内：第一次点击只弹确认框，必须再点「退出」才真正登出。
    // 注意 antd 会给两字按钮自动插空格（DOM 文本是「退 出」），只能用正则匹配，且锚定避免命中「退出登录」。
    await page.getByRole("button", { name: /^退\s*出$/ }).click();
    await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
    await expect(page.getByLabel("用户名")).toBeVisible();
    await expect(page.getByLabel("密码", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeInViewport();
    const bookmark = "/#/business/ledger?keyword=HS0001";
    await page.goto(bookmark);
    await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const ledger = page.getByRole("tabpanel", { name: "订单台账", exact: true });
    await expect(ledger.getByRole("searchbox")).toHaveValue("HS0001");
    await expect(page).toHaveURL(bookmark);
  });

  test("登录页 mobile", { tag: ["@mock-ui", "@v-login"] }, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByRole("button", { name: "我的", exact: true }).click();
    await page.getByRole("main").getByRole("button", { name: "退出登录" }).click();
    await page.getByRole("button", { name: /^退\s*出$/ }).click();
    await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
    await expect(page.getByLabel("用户名")).toBeVisible();
    await expect(page.getByLabel("密码", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/#\/workbench$/);
    const nav = page.getByRole("navigation", { name: "主导航" });
    await expect(nav.getByRole("button", { name: "工作台", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("button", { name: "业务", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "客户", exact: true })).toBeVisible();
  });
});

test.describe("资金总览触屏布局", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

  test("手机资金总览按业务期显示资金构成和账户金额，划转前核对双方余额", { tag: ["@mock-ui", "@v-finance-overview"] }, async ({ page }) => {
    const items = [{
      pool_id: 1, pool_code: "ZJ01", pool_name: "微信经营户", pool_type: "WECHAT", status: "ACTIVE", is_default: true, note: null,
      income: "830.00", expense: "320.00", adjustment: "-10.00", transfer_in: "0.00", transfer_out: "45.00",
      cash_balance: "500.00", available: "500.00", deposit_held: "75.00",
    }, {
      pool_id: 2, pool_code: "ZJ02", pool_name: "支付宝备用户", pool_type: "ALIPAY", status: "ACTIVE", is_default: false, note: null,
      income: "315.00", expense: "215.00", adjustment: "0.00", transfer_in: "45.00", transfer_out: "0.00",
      cash_balance: "100.00", available: "100.00", deposit_held: "50.00",
    }];
    await page.route(/\/api\/finance\/overview(?:\?|$)/, route => route.fulfill({ json: {
      items, available: "600.00", deposit_held: "125.00", total_funds: "1000.00", installment_occupied: "75.00",
      in_transit_cost: "200.00", open_count: 2, open_difference: "18.50",
      period: {
        start: "2026-11-21", end: "2026-12-20", as_of: "2026-12-16", opening: "-123790.00",
        inflow: "124500.00", outflow: "100.00", net: "124400.00", adjustment: "-10.00", transfer_in: "45.00", transfer_out: "45.00",
      },
    } }));
    await page.goto("/#/funds");
    const panel = page.getByRole("tabpanel", { name: "总览", exact: true });
    const capital = panel.locator(".h5-funds-capital");
    const period = panel.getByRole("region", { name: "本期资金变化" });
    const accounts = panel.locator(".finance-overview-records .h5-record__summary");
    for (const [width, height] of [[320, 680], [390, 844], [430, 932], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await expect(capital).toContainText(/资金总额\s*¥1,000\.00/);
      await expect(capital).toContainText("2026-12-16");
      await expect(capital.locator(".h5-funds-pie__disc")).toBeVisible();
      await expect(capital).not.toContainText(/在途净额|重复押金/);
      for (const [label, amount, share] of [
        ["可用余额", "600.00", "60%"], ["押金占用", "125.00", "12.5%"],
        ["在途成本", "200.00", "20%"], ["分期资金占用", "75.00", "7.5%"],
      ]) {
        const legend = capital.locator(".ui-stat").filter({ hasText: label });
        await expect(legend.locator(".ui-money")).toHaveText("¥" + amount);
        await expect(legend.locator(".h5-funds-pie__share")).toHaveText(share);
      }
      await expect.poll(() => capital.locator(".h5-funds-pie__share").evaluateAll(shares =>
        shares.length === 4 && shares.every(share => {
          const box = share.getBoundingClientRect();
          const cell = share.closest(".ui-stat")!.getBoundingClientRect();
          return box.height <= parseFloat(getComputedStyle(share).lineHeight) + 1 && box.right <= cell.right + 1;
        })), { message: width + "px 下占比在本格内完整显示一行" }).toBe(true);
      await expect(period).toContainText("2026-11-21 至 2026-12-20");
      const net = period.locator(".ui-stat").filter({ hasText: "净流入" }).locator(".ui-stat__value");
      await expect(net).toHaveText("¥124,400.00");
      await expect.poll(() => net.evaluate(node =>
        getComputedStyle(node, "::before").content === '"+"' &&
        node.getBoundingClientRect().height <= parseFloat(getComputedStyle(node).lineHeight) + 1
      ), { message: width + "px 下正号与六位数净流入同一行" }).toBe(true);
      await expect(period).toContainText(/转入\s*¥45(?![\d.])/);
      await expect(period).toContainText(/转出\s*¥45(?![\d.])/);
      await expect(period).toContainText(/校准\s*¥[-−]10(?![\d.])/);
      await expect(accounts).toHaveCount(items.length);
      for (const item of items) {
        const row = panel.locator(".finance-overview-records .h5-record").filter({ hasText: item.pool_name });
        await expect(row.locator('[data-field-key="status"] dd')).toHaveText("启用");
        await expect(row.locator('[data-field-key="income"]')).toHaveCount(0);
        await row.getByRole("button", { name: "更多字段" }).tap();
        for (const key of ["available", "deposit_held", "income", "expense"] as const) {
          await expect(row.locator('[data-field-key="' + key + '"] .ui-money').first()).toContainText(item[key]);
        }
        await row.getByRole("button", { name: "收起字段" }).tap();
      }
      await expect.poll(() => accounts.evaluateAll(rows => rows.length > 0 && rows.every(row => {
        const box = row.getBoundingClientRect();
        const badge = row.querySelector('[data-field-key="status"] dd')!.getBoundingClientRect();
        return badge.height > 0 && Math.abs((box.top + box.bottom - badge.top - badge.bottom) / 2) <= 1
          && Array.from(row.querySelectorAll(".ui-money")).every(node => {
            const value = node.getBoundingClientRect();
            return value.width > 0 && value.left >= box.left - 1 && value.right <= box.right + 1
              && node.scrollWidth <= node.clientWidth + 1;
          });
      })), { message: width + "px 下账户状态整行居中，金额完整显示" }).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: "划转", exact: true }).tap();
    const dialog = page.getByRole("dialog", { name: "划转", exact: true });
    await expect(dialog.getByRole("button", { name: "确认划转" })).toBeVisible();
    await waitStableGeometry(dialog);
    const preview = dialog.locator(".h5-transfer-preview");
    await expect(preview).toHaveCount(0);
    for (const [index, label] of ["转出资金账户", "转入资金账户"].entries()) {
      await dialog.locator(".ant-select-selector").filter({ has: page.getByRole("combobox", { name: label }) }).tap();
      const option = page.getByRole("option", { name: items[index].pool_name, exact: true });
      await option.tap();
      await expect(option).toBeHidden();
    }
    await expect(preview).toBeVisible();
    await expect(preview.locator(":scope > div")).toHaveText([
      /转出\s*微信经营户\s*当前可用\s*¥500\.00/, /转入\s*支付宝备用户\s*当前可用\s*¥100\.00/,
    ]);
  });
});

test.describe("客户列表触屏布局", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

  test("手机客户三页状态与箭头分别对齐，利润金额紧跟标签并区分待关联客户和订单", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty", "@v-customers-leads"] }, async ({ page }) => {
    const parties = [
      { id: 1, display_name: "清川", status: "ACTIVE", cumulative_profit: "0.00" },
      { id: 2, display_name: "南山星河游戏服务工作室运营负责人", status: "DISABLED", cumulative_profit: "-186.00" },
    ];
    const leads = [
      ...parties.map(p => ({ id: p.id, lead_no: "XQ010" + p.id, customer_id: p.id, customer_display_name: p.display_name,
        status: "CONVERTED", converted_order_id: p.id + 10, order_profit: p.cumulative_profit })),
      { id: 3, lead_no: "XQ0103", customer_id: null, customer_display_name: "", status: "OPEN", pending_conversion: true },
      { id: 4, lead_no: "XQ0104", customer_id: 1, customer_display_name: "清川", status: "OPEN", pending_conversion: true },
    ];
    const counts = { total_count: 2, month_count: 2, today_count: 1 };
    await page.route(/\/api\/customers(?:\?|$)/, route => route.fulfill({ json: {
      items: parties.map(p => ({ ...p, customer_no: "KH010" + p.id })), total: 2,
    } }));
    await page.route(/\/api\/customers\/summary(?:\?|$)/, route => route.fulfill({ json: counts }));
    await page.route(/\/api\/counterparties\/page(?:\?|$)/, route => route.fulfill({ json: {
      items: parties.map(p => ({ ...p, counterparty_no: "CP010" + p.id, type: "PEER" })), total: 2, ...counts,
    } }));
    await page.route(/\/api\/leads\/page(?:\?|$)/, route => route.fulfill({ json: { items: leads, total: leads.length } }));
    await page.route(/\/api\/leads\/summary(?:\?|$)/, route => route.fulfill({ json: { total_count: leads.length, open_count: 2 } }));
    await page.goto("/#/customers");
    for (const name of ["客户档案", "合作方", "客户需求池"]) {
      await page.getByRole("tab", { name, exact: true }).tap();
      const panel = page.getByRole("tabpanel", { name, exact: true });
      const rows = panel.locator("button.h5-party-row");
      await expect(rows).toHaveCount(name === "客户需求池" ? leads.length : parties.length);
      await expect(rows.locator(".h5-party-row__profit .ui-money")).toHaveText(["¥0.00", /¥[-−]186\.00/]);
      if (name === "客户需求池") {
        await expect(rows.filter({ hasText: "XQ0103" }).locator(".ui-status-tag")).toHaveText("待关联客户");
        await expect(rows.filter({ hasText: "XQ0104" }).locator(".ui-status-tag")).toHaveText("待关联订单");
        await expect(rows.filter({ hasText: "XQ0103" })).not.toContainText("null");
      }
      for (const [width, height] of [[320, 680], [390, 844], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await expect(panel.getByRole("button", { name: /^筛选/ })).toHaveAttribute("aria-expanded", "false");
        await expect(panel.locator(".ui-toolbar-period")).toBeHidden();
        await expect.poll(() => rows.evaluateAll(nodes => {
          const rect = (row: Element, selector: string) => row.querySelector(selector)!.getBoundingClientRect();
          const aligned = (selector: string) => nodes.every(row => Math.abs(rect(row, selector).right - rect(nodes[0], selector).right) <= 1);
          return nodes.length >= 2 && aligned(".ui-status-tag") && aligned(".h5-card-button__arrow") && nodes.every(row => {
            const arrow = rect(row, ".h5-card-button__arrow");
            const tag = rect(row, ".ui-status-tag"), box = row.getBoundingClientRect();
            const center = (r: DOMRect) => r.top + r.height / 2;
            if (Math.abs(center(tag) - center(box)) > 1 || Math.abs(center(tag) - center(arrow)) > 1) return false;
            if (row.scrollWidth > row.clientWidth + 1 || arrow.right > innerWidth || tag.right > arrow.left) return false;
            const money = row.querySelector(".h5-party-row__profit .ui-money");
            if (!money) return true;
            const label = document.createRange();
            label.selectNodeContents(money.closest(".h5-party-row__profit")!);
            label.setEndBefore(money);
            const value = money.getBoundingClientRect(), text = label.getBoundingClientRect();
            return value.width > 0 && value.bottom <= box.bottom && value.top < text.bottom && text.top < value.bottom
              && value.left >= text.right - 1 && value.left <= text.right + 8 && value.right <= tag.left;
          });
        }), { message: name + " " + width + "px 下状态和箭头对齐，利润金额紧跟标签" }).toBe(true);
      }
    }
  });

  test("手机客户与合作方详情每行两组资料，标签和值横排且长内容不越界", { tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty"] }, async ({ page }) => {
    const contact = { display_name: "青岚工作室", contact_name: "云岫", phone: "00000440003", status: "ACTIVE",
      creator_display_name: "dev-h5-fixture", note: "业务记录", wechat: "wx_" + "a".repeat(40) };
    await page.route(/\/api\/customers\/20\/detail$/, route => route.fulfill({ json: {
      customer: { ...contact, id: 20, customer_no: "CUS0020", extra_values: { credit_level: "黑名单", paid: true } },
      overview: {}, business: [], installments: [],
    } }));
    await page.route(/\/api\/order-form-fields\?.*order_type_code=CUSTOMER\b/, route => route.fulfill({ json:
      [["credit_level", "信用评级"], ["paid", "是否包赔"]].map(([field_key, label], id) =>
        ({ id, field_key, label, is_custom: true, is_active: true, field_type: "TEXT", order_type_code: "CUSTOMER" })),
    }));
    await page.route(/\/api\/counterparties\/6$/, route => route.fulfill({ json: {
      ...contact, id: 6, counterparty_no: "CP0006", type: "PEER", overview: { order_count: 0, cumulative_profit: "0.00" }, orders: [],
    } }));
    for (const customer of [true, false]) {
      await page.goto(customer ? "/#/customers/profiles/20" : "/#/customers/counterparties/6");
      const detail = page.getByRole("region", { name: customer ? "客户详情" : "合作方详情" });
      const identity = customer ? ["客户编号", "CUS0020", "名字"] : ["合作方编号", "CP0006", "名称"];
      const pairs = [[...identity, contact.display_name], ["联系人", "云岫", "手机", contact.phone]];
      if (customer) pairs.push(["创建操作人", "dev-h5-fixture", "备注", "业务记录"], ["信用评级", "黑名单", "是否包赔", "是"]);
      await expect(detail.getByText(contact.wechat, { exact: true })).toBeVisible();
      for (const width of [390, 320, 640]) {
        await page.setViewportSize({ width, height: 844 });
        for (const texts of pairs) {
          const cells = texts.map(text => detail.getByText(text, { exact: true }));
          await expect.poll(async () => {
            const boxes = await Promise.all(cells.map(cell => cell.boundingBox()));
            return boxes.every((box, i) => box && box.width > 0 && box.x + box.width <= width &&
              (!i || box.x >= boxes[i - 1]!.x + boxes[i - 1]!.width - 1) &&
              Math.abs(box.y + box.height / 2 - boxes[0]!.y - boxes[0]!.height / 2) < 2);
          }, { message: width + "px " + texts.join(" ") }).toBe(true);
        }
        const code = detail.getByText(identity[1], { exact: true });
        expect(await code.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        }), identity[1] + " 与复制图标同排，编号完整").toBe(1);
        expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
          [...node.querySelectorAll("td")].every(cell => cell.scrollWidth <= cell.clientWidth + 1))).toBe(true);
      }
    }
  });

  test("手机客户详情的分期状态避开展开按钮，展开后保留已收金额", { tag: ["@mock-ui", "@v-business-installments", "@v-customers-profiles"] }, async ({ page }) => {
    await page.route(/\/api\/customers\/1\/detail$/, route => route.fulfill({ json: {
      customer: { id: 1, customer_no: "KH0001", display_name: "清川", status: "ACTIVE" },
      overview: { installment_paid_total: "130.00", installment_remaining_total: "80.00" },
      business: [],
      installments: [
        { id: 1, inst_no: "FQ0001", order_no: "HS0001", display_status: "SETTLED", paid_amount: "100.00", remaining_amount: "0.00", overdue_periods: 0 },
        { id: 2, inst_no: "FQ0002", order_no: "HS0002", display_status: "OVERDUE", paid_amount: "30.00", remaining_amount: "80.00", overdue_periods: 1 },
      ],
    } }));
    await page.goto("/#/customers/profiles/1");
    const records = page.getByRole("region", { name: "客户详情" }).locator(".h5-record");
    await expect(records).toHaveCount(2);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => records.evaluateAll(rows => rows.every((row, index) => {
        const box = row.querySelector(".h5-record__summary")!.getBoundingClientRect();
        const tag = row.querySelector(".ui-status-tag")!.getBoundingClientRect();
        const toggle = row.querySelector("button[aria-expanded]")!.getBoundingClientRect();
        return tag.right + 8 <= toggle.left && (index !== 0 || Math.abs(tag.top + tag.height / 2 - box.top - box.height / 2) <= 1);
      }))).toBe(true);
    }
    const overdue = records.filter({ hasText: "FQ0002" });
    const toggle = overdue.getByRole("button");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.tap();
    await expect(overdue.getByText("¥30.00", { exact: true })).toBeVisible();
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(overdue).toContainText("逾期 1 期");
  });
});

test.describe("业务列表触屏布局", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

  async function checkSingleStatus(page: Page, rows: Locator) {
    for (const [width, height] of [[320, 667], [390, 844], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => rows.evaluateAll(nodes => nodes.length > 0 && nodes.every(row => {
        const center = (r: DOMRect) => r.top + r.height / 2;
        const progress = row.querySelector(".contract-progress")?.getBoundingClientRect();
        const box = (progress ? row.querySelector(".h5-card-button__heading")! : row).getBoundingClientRect();
        const tag = row.querySelector(".ui-status-tag")?.getBoundingClientRect();
        const arrow = row.querySelector(".h5-card-button__arrow")!.getBoundingClientRect();
        return tag && tag.height >= 24 && Math.abs(center(tag) - center(box)) <= 1
          && Math.abs(center(tag) - center(arrow)) <= 1 && tag.right + 8 <= arrow.left
          && row.scrollWidth <= row.clientWidth + 1 && arrow.right <= innerWidth
          && Array.from(row.querySelectorAll("a")).every(link => link.getBoundingClientRect().right <= tag.left)
          && (!progress || (progress.left <= box.left + 1 && progress.right >= arrow.right - 1))
          && Array.from(row.querySelectorAll(".ui-money")).every(value => {
            const rect = value.getBoundingClientRect();
            return progress ? rect.top >= tag.bottom - 1 && rect.bottom <= progress.top + 1 : rect.right <= tag.left;
          });
      })), { message: width + "px 下有回款进度时状态与标题对齐、进度通栏，其余状态整行居中" }).toBe(true);
    }
  }

  test("手机库存保留历史游戏名称，库龄居中且成本和客户链接各自可读", { tag: ["@mock-ui", "@v-business-inventory"] }, async ({ page }) => {
    const items = ["0.00", "112348665.20"].map((actual_cost, index) => ({
      account: { id: index + 1, game_type: "old_game", game_account: "317179978" + index, status: "WAITING",
        stock_no: "KU_0000" + (index + 1), inventory_age_days: index * 8, inventory_age_level: index ? "OVERDUE" : "NORMAL", actual_cost },
      order: { id: index + 1, order_no: "HS000" + (index + 1), order_type: "HS", status: "ACTIVE",
        account_game_type: "old_game", account_game_type_label: "历史游戏名称", customers: [{ id: 7, role: "SELLER", name: "清川" }] },
    }));
    await page.route(/\/api\/stocks\/inventory\/ledger\?/, route => route.fulfill({ json: {
      items, total: 2, facet_total: 2, type_counts: { RECOVERY: 2 }, game_types: ["old_game"],
      stats: { account_count: 2, in_transit_cost: "112348665.20", over_7d_count: 1, over_30d_count: 0 },
    } }));
    await page.goto("/#/business/inventory");
    const rows = page.locator(".inventory-h5-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("历史游戏名称");
    await expect(rows.locator(".ui-status-tag")).toHaveText(["在手 0 天", "在手 8 天"]);
    await expect(rows.last().locator(".ui-status-tag")).toHaveClass(/ant-tag-red/);
    await expect(rows.locator(".ui-money")).toHaveText(["¥0.00", "¥112,348,665.20"]);
    const total = page.locator(".inventory-h5-ledger .ui-stat__value .ui-money");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => total.evaluate(node => {
        const amount = document.createRange();
        amount.selectNodeContents(node);
        return new Set(Array.from(amount.getClientRects(), rect => Math.round(rect.bottom))).size;
      }), { message: width + "px 下在途成本保留完整小数" }).toBe(1);
    }
    await checkSingleStatus(page, rows);
    await rows.first().getByRole("link", { name: "清川" }).tap();
    await expect(page).toHaveURL(/#\/customers\//);
  });

  test("手机分期单状态与箭头对齐，区分剩余零值、缺失及逾期未收", { tag: ["@mock-ui", "@v-business-installments"] }, async ({ page }) => {
    const items = ["0.00", null, "112348665.20"].map((remaining_receivable, index) => ({
      id: index + 1, inst_no: "HS000" + (index + 1) + "-INS01", remaining_receivable,
      total_receivable: ["100.00", "0.00", "224697330.40"][index],
      paid_amount: ["100.00", "0.00", "112348665.20"][index],
      display_status: ["SETTLED", "ACTIVE", "OVERDUE"][index], available_actions: [],
      order: { party_customers: [{ id: 7, name: "王者荣耀安卓微信区客户" }] },
      next_payment: index === 2 ? { is_overdue: true, due_on: "2026-11-10", remaining_amount: "270.00" } : null,
    }));
    await page.route(/\/api\/installments\?/, route => route.fulfill({ json: { items, total: items.length } }));
    await page.goto("/#/business/collections");
    const rows = page.locator(".contract-h5-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.locator(".contract-progress")).toHaveText(["100%", "50%"]);
    await expect(rows.nth(1).getByRole("progressbar")).toHaveCount(0);
    await expect(rows.last().getByRole("progressbar", { name: "回款进度" })).toHaveAttribute("value", "50");
    await expect(rows.first().locator(".h5-card-button__heading [data-field-key] dd")).toHaveText(["王者荣耀安卓微信区客户", "HS0001-INS01"]);
    await checkSingleStatus(page, rows);
    await expect(rows.locator('[data-field-key="remaining"] dd')).toHaveText(["¥0.00", "—", "¥112,348,665.20"]);
    await expect(rows.locator('[data-field-key="overdue_remaining"] dd')).toHaveText("¥270.00");
    await page.route(/\/api\/list-columns$/, route => route.fulfill({ json: [{
      code: "INSTALLMENT", columns: [{ key: "paid_amount", is_visible: false }],
    }] }));
    await page.reload();
    await expect(rows).toHaveCount(3);
    await expect(rows.getByRole("progressbar")).toHaveCount(0);
    await checkSingleStatus(page, rows);
    await rows.last().getByRole("link").tap();
    await expect(page).toHaveURL(/#\/customers\//);
    await expect(page.getByRole("dialog", { name: "合约详情" })).toHaveCount(0);
  });
});

test("建单分别读取 PC 与 H5 布局，最大化、还原及切换端别保留草稿", { tag: ["@mock-ui", "@v-business-create"] }, async ({ page }, testInfo) => {
  await page.route("**/order-form-fields/device-layouts?order_type_code=HS", route => route.fulfill({ json: {
    pc: { device: "pc", width: 1080, columns: 2, sections: {} },
    h5: { device: "h5", mode: "sheet", columns: 1, sections: {} },
  } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: /自营·回收/ }).click();
  const modal = page.locator(".business-registration-modal .ant-modal");
  const field = modal.locator("#game_account_note");
  await expect(modal).toHaveCSS("width", "1080px");
  await field.fill("切换布局测试");
  await modal.getByRole("button", { name: "最大化" }).click({ timeout: 8000 });
  await expect(modal).toHaveCSS("width", "1440px");
  expect(await accountFieldColumns(modal)).toBe(2);
  await modal.getByRole("button", { name: "还原窗口" }).click({ timeout: 8000 });
  await expect(modal).toHaveCSS("width", "1080px");
  for (const width of [961, 960, 720, 641, 640, 480, 390, 360, 641, 1440]) {
    await page.setViewportSize({ width, height: width === 720 ? 450 : 844 });
    const mobile = width <= 640;
    await expect(page.locator(mobile ? ".h5-modal-sheet" : ".pc-modal-complex")).toBeVisible();
    await expect(modal.locator(".resizable-modal__resize-handle")).toHaveCount(mobile ? 0 : 8);
    await expect(field).toHaveValue("切换布局测试");
    await waitStableGeometry(modal);
    const footer = modal.locator(".ant-modal-footer");
    await expect(footer.getByRole("button", { name: "创建订单" }), width + "px 底部操作可达").toBeInViewport({ ratio: 1 });
    expect(await modal.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    if ([390, 720, 1440].includes(width)) await page.screenshot({ path: testInfo.outputPath("layout-" + width + ".png") });
  }
});

test("配置中心保存分端布局后刷新建单，PC 和 H5 各取本端设置", { tag: ["@v-settings-config", "@v-business-create"] }, async ({ page, request }, testInfo) => {
  const url = "/api/order-form-fields/device-layouts?order_type_code=HS";
  const headers = { "X-Dev-User": "admin" };
  const read = await request.get(url, { headers });
  expect(read.status()).toBe(200);
  const original = await read.json();
  const openSettings = async (desktop: boolean) => {
    await page.goto(desktop ? "/#/settings" : "/#/settings/config-center/field/form-fields");
    if (desktop) {
      await page.getByRole("tab", { name: "配置中心", exact: true }).click();
      await page.getByTestId("center-nav-form-fields").click();
    }
  };
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(true);
    const editor = page.locator(".device-layout-editor");
    const save = async (device: string) => {
      const result = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === "PUT");
      await editor.getByRole("button", { name: "保存" + device + "布局" }).click();
      expect((await result).ok()).toBeTruthy();
    };
    await page.getByText("PC 布局", { exact: true }).click();
    await editor.getByText("3", { exact: true }).click();
    await save("PC");
    await page.getByText("H5 布局", { exact: true }).click();
    await editor.getByText("底部弹出", { exact: true }).click();
    await save("H5");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("about:blank");
      await openSettings(width > 640);
      await page.getByText(width > 640 ? "PC 布局" : "H5 布局", { exact: true }).click();
      await expect(editor.locator(".ant-segmented-item-selected").filter({ hasText: width > 640 ? /^3$/ : /底部弹出/ })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("editor-" + width + ".png") });
      await page.goto("/#/");
      await page.getByRole("button", { name: /自营·回收/ }).click();
      const modal = page.locator(width > 640 ? ".pc-modal-columns-3 .ant-modal" : ".h5-modal-sheet .ant-modal");
      await expect(modal).toBeVisible();
      await waitStableGeometry(modal);
      expect(await accountFieldColumns(modal)).toBe(width > 640 ? 3 : 1);
    }
  } finally {
    for (const device of ["pc", "h5"]) {
      expect((await request.put(url, { headers, data: original[device] ?? { device, sections: {} } })).ok()).toBeTruthy();
    }
  }
});

for (const mobile of [false, true]) {
  test.describe(mobile ? "H5 档案订单" : "PC 档案订单", () => {
    test.use({ hasTouch: mobile, isMobile: mobile, viewport: { width: mobile ? 390 : 1440, height: 900 } });
    test("从客户及合作方档案打开订单后返回原档案", {
      tag: ["@mock-ui", "@v-customers-profiles", "@v-customers-counterparty"],
    }, async ({ page }) => {
      const order = { order_id: 875, order_no: "HS0875", order_type: "HS", status: "COMPLETED",
        trade_date: "2026-10-17", roles: ["BUYER"], profit: "40.00" };
      const party = { display_name: "青岚", status: "ACTIVE", overview: { order_count: 1, cumulative_profit: "40.00" } };
      await page.route("**/api/customers/20/detail", route => route.fulfill({ json: {
        customer: { ...party, id: 20, customer_no: "CUS0020" }, overview: party.overview, business: [order],
        installments: [{ ...order, id: 1, inst_no: "FQ0875", display_status: "SETTLED", paid_amount: "100.00",
          remaining_amount: "0.00", overdue_periods: 0 }],
      } }));
      await page.route("**/api/counterparties/6", route => route.fulfill({ json: {
        ...party, id: 6, counterparty_no: "CP0006", type: "PEER", orders: [{ ...order, roles: ["PEER"] }],
      } }));
      await page.route("**/api/orders/875/execution-detail?*", route => route.fulfill({ json: {
        account: { id: 875, source_order_id: 875, game_account: "档案关联账号875" },
        orders: [{ ...order, active_consignments: [], events: [] }],
        detail_view: { operation_rows: [], finance_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [], execution_rows: [] },
      } }));
      await page.route("**/api/orders/875/cashflow-details?*", route => route.fulfill({ json: {
        items: [], summary: { count_in: 0, count_out: 0, total_in: "0.00", total_out: "0.00" },
      } }));
      for (const customer of [true, false]) {
        const path = mobile ? (customer ? "profiles/20" : "counterparties/6") : "";
        const query = customer ? "customer_id=20" : "counterparty_id=6";
        await page.goto("/#/customers" + (mobile ? "/" + path : "?" + query));
        const links = page.getByRole("button", { name: "HS0875", exact: true });
        await expect(links.first()).toBeVisible();
        if (mobile && customer) await page.getByRole("row").filter({ hasText: "FQ0875" }).getByRole("button", { name: "更多字段" }).tap();
        await expect(links).toHaveCount(customer ? 2 : 1);
        const url = page.url();
        for (const link of await links.all()) {
          if (mobile) await link.tap();
          else await link.click();
          const detail = page.getByRole("dialog", { name: "订单详情" });
          await expect(detail).toContainText("档案关联账号875");
          await detail.getByRole("button", { name: /关闭|Close/ }).first().click();
          await expect(detail).toBeHidden();
          await expect(link).toBeVisible();
          expect(page.url()).toBe(url);
        }
      }
    });
  });
}
