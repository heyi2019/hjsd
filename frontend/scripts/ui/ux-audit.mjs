/**
 * UX 巡检脚本 —— 对运行中的前端做一次真实浏览器体验体检。
 *
 * 覆盖：CLS、文字对比度（WCAG AA）、触控目标、可访问名、键盘焦点环、
 *      双端容器、间距、浮层和操作边界、控制台异常、500 错误可见性、导航状态保持。
 *
 * 用法：
 *   1) cd frontend && VITE_API_BASE=/api npm run dev -- --port 5180 --strictPort
 *   2) node scripts/ui/ux-audit.mjs
 * 环境变量：UXP_BASE（默认 http://localhost:5180/）、UXP_OUT（默认 /tmp/ux-audit）
 *
 * UXP_STATES 可传入同一构建的离线专项 ui-states.json。
 * UXP_THEME 可指定 light、dark、black 或 system，默认使用浅色。每个视口独立统计对比度、触控与边界。
 * 注意：PAGES 里的 nav/tab 文本与侧栏、Tab 标签绑定，导航改名需同步本文件。
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import { measureAccessibility, inspectContrast, measureFocusPath } from "./ux-accessibility.mjs";
import { standard, auditViewports as VIEWPORTS } from "./standards.mjs";
import { measureContrast } from "./ux-contrast-pixels.mjs";
import { stateViews, summarizeViews, accessibilityFailures, navigationTargets, summarizeCoverage } from "./ux-coverage.mjs";
import { expandedFilters, measureBoundaries } from "./ux-boundaries.mjs";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright");

const THEME = process.env.UXP_THEME ?? "light";
if (!["light", "dark", "black", "system"].includes(THEME)) throw Error("UXP_THEME 只支持 light、dark、black 或 system");
const BASE = process.env.UXP_BASE ?? "http://localhost:5180/";
const OUT = process.env.UXP_OUT ?? "/tmp/ux-audit";
fs.mkdirSync(OUT + "/shots", { recursive: true });

const PAGES = [
  { key: "workbench", name: "工作台", nav: "工作台" },
  { key: "business-default", name: "业务中心（默认落点）", nav: "业务中心" },
  { key: "business-ledger", name: "业务中心·订单台账", nav: "业务中心", tab: "订单台账" },
  { key: "customers", name: "客户中心", nav: "客户中心" },
  { key: "funds", name: "资金中心", nav: "资金中心" },
  { key: "operations", name: "经营中心", nav: "经营中心" },
  { key: "settings", name: "设置", nav: "设置" },
];

function bind(page, bucket) {
  page.on("console", (m) => {
    if (m.type() === "error") bucket.errors.push(m.text().slice(0, 200));
    if (m.type() === "warning") bucket.warns.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => bucket.pageErrors.push(String(e).slice(0, 200)));
}

async function bootPage(context) {
  const bucket = { errors: [], warns: [], pageErrors: [] };
  const page = await context.newPage();
  bind(page, bucket);
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.locator(".nav-item:visible, .login-card:visible").first().waitFor({ timeout: 15000 });
  return { page, bucket };
}

async function navTo(page, p) {
  await page.waitForSelector(".nav-item", { timeout: 15000 });
  const direct = page.locator(".nav-item").filter({ hasText: p.nav }).first();
  if (await direct.count()) {
    await direct.click();
  } else {
    await page.locator(".nav-item").filter({ hasText: "管理" }).first().click();
    await page.waitForTimeout(800);
    await page.getByRole("menuitem").filter({ hasText: p.nav }).first().click();
  }
  await page.waitForTimeout(1800);
  if (p.tab) {
    const tab = page.getByRole("tab", { name: p.tab }).first();
    await tab.click({ timeout: 15000 });
    await page.waitForTimeout(1500);
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: VIEWPORTS[0].w, height: VIEWPORTS[0].h } });
  await context.addInitScript(theme => localStorage.setItem("heijin-theme-mode", theme), THEME);
  await context.addInitScript(() => {
    window.__cls = null;
    window.__shifts = [];
    if (!window.PerformanceObserver?.supportedEntryTypes?.includes("layout-shift")) return;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts.push(Math.round(e.value * 10000) / 10000); }
        }
      }).observe({ type: "layout-shift", buffered: true });
      window.__cls = 0;
    } catch (error) {
      console.warn("布局偏移采样初始化失败", error);
    }
  });

  const t0 = Date.now();
  const { page: first, bucket: firstBucket } = await bootPage(context);
  const bootMs = Date.now() - t0;
  const enteredApp = await first.evaluate(() => document.querySelectorAll(".nav-item").length > 0 && !document.body.innerText.includes("登录工作台"));
  const bootCls = await first.evaluate(() => ({ cls: window.__cls == null ? null : Math.round(window.__cls * 10000) / 10000, shifts: window.__shifts.slice(0, 10) }));
  const build = await first.evaluate(()=>document.querySelector('meta[name="erp-ui-build"]')?.content);
  const results = { discovered:[], build, theme: THEME, generatedAt: new Date().toISOString(), base: BASE, devAutoLogin: enteredApp, bootMs, bootCls: bootCls.cls, bootShifts: bootCls.shifts, pages: [] };
  console.error(`[boot] enteredApp=${enteredApp} bootMs=${bootMs} cls=${bootCls.cls}`);
  await first.screenshot({ path: OUT + "/shots/00-boot.png" });
  await first.close();
  if (!enteredApp) {
    fs.writeFileSync(OUT + "/result.json", JSON.stringify(results, null, 2));
    await browser.close();
    process.exit(2);
  }

  for (const p of PAGES) {
    const { page, bucket } = await bootPage(context);
    await page.evaluate(() => { if (window.__cls != null) window.__cls = 0; window.__shifts = []; });
    const tNav = Date.now();
    await navTo(page, p);
    const navMs = Date.now() - tNav;

    const cls = await page.evaluate(() => ({ cls: window.__cls == null ? null : Math.round(window.__cls * 10000) / 10000, shifts: window.__shifts.slice(0, 8) }));
    const contrast = await page.evaluate(inspectContrast);
    const a11y = await measureAccessibility(page, true);
    const tabs = page.getByRole("tab");
    const meta = {
      tabs: (await tabs.allTextContents()).map(s => s.trim()).filter(Boolean),
      activeTab: (await page.getByRole("tab", { selected: true }).first().textContent({ timeout: 500 }).catch(() => "")).trim(),
      ...await page.evaluate(() => ({
        title: (document.querySelector("h1")?.textContent || "").trim(),
        url: location.href,
        bodyTextLen: (document.body.innerText || "").length,
        emptyState: /暂无|没有数据|无数据/.test(document.body.innerText || ""),
      })),
    };

    const tabSeq = [];
    await page.mouse.move(0, 0);
    const responsive = {};
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.waitForTimeout(800);
      responsive[vp.name] = await page.evaluate(() => ({
        hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        navItemsVisible: Array.from(document.querySelectorAll(".nav-item")).filter((n) => n.getBoundingClientRect().width > 0).length,
        moreBtn: Boolean(document.querySelector('.nav-list [data-nav-key="me"]')?.getBoundingClientRect().width),
      }));
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const view = responsive[vp.name];
      view.theme = await page.locator("html").getAttribute("data-theme");
      view.surface = await page.locator("html").getAttribute("data-dark-surface");
      const expected = THEME === "system" ? await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
        : THEME === "black" ? "dark" : THEME;
      if (view.theme !== expected || view.surface !== (THEME === "black" ? "black" : null)) throw Error("主题未生效 " + p.name + " " + vp.name);
      view.contrast = await measureContrast(page);
      view.a11y = await measureAccessibility(page, true);
      // 在聚焦跳转链接和溢出页签前取证，避免焦点过渡遮挡默认页面。
      await page.screenshot({ animations: "disabled", path: `${OUT}/shots/${p.key}-${vp.name}.png` });
      const boundaries = await measureBoundaries(page);
      boundaries.key = p.key;
      boundaries.width = vp.w;
      boundaries.viewportName = vp.name;
      boundaries.state = THEME;
      boundaries.family = (vp.w <= standard.viewport.narrow ? "h5/" : "pc/") + p.key;
      boundaries.required.push("section");
      const missing = boundaries.required.some(key => !boundaries.coverage[key]) || !boundaries.counts.actions;
      view.accessibilityFailures = accessibilityFailures(view.contrast, view.a11y);
      if (view.accessibilityFailures.length) {
        console.error("[无障碍]", p.name, vp.w, JSON.stringify(view.accessibilityFailures.slice(0, 5)));
        process.exitCode = 1;
      }
      responsive[vp.name].boundaries = boundaries;
      if (missing || boundaries.violations.length) {
        console.error(`[边界] ${p.name} ${vp.w}px 受检容器 ${boundaries.counts.containers}，异常 ${boundaries.violations.length} 项`);
        process.exitCode = 1;
      }
      // 按组件主动进入只读展开态，不依赖页面名称或筛选文案。逐个恢复，避免状态串联。
      if (vp.name === "mobile-standard") {
        for await (const [index,sample] of expandedFilters(page)) {
          Object.assign(sample,{key:p.key,width:vp.w,state:"expanded",family:boundaries.family+"/expanded/"+index});
          results.discovered.push({theme:view.theme,surface:view.surface,boundaries:sample,
            contrast:await measureContrast(page),a11y:await measureAccessibility(page,true)});
        }
      }
      // Tab 会滚动内层容器。下一档默认布局不能沿用键盘遍历后的滚动位置。
      const positions = await page.evaluateHandle(() => {
        const offsets = Array.from(document.querySelectorAll("*"))
          .filter(n=>n.scrollHeight>n.clientHeight || n.scrollWidth>n.clientWidth)
          .map(n=>[n,n.scrollTop,n.scrollLeft]);
        const body = document.body;
        const previous = body.getAttribute("tabindex");
        body.tabIndex = -1;
        body.focus({preventScroll:true});
        if (previous === null) body.removeAttribute("tabindex");
        else body.setAttribute("tabindex", previous);
        return offsets;
      });
      const {samples,...focus} = await measureFocusPath(page,{forward:vp === VIEWPORTS[0] ? 20 : 12});
      view.focus = focus;
      tabSeq.push(...samples);
      if (!focus.sampled || focus.failed) {
        console.error("[键盘焦点]",p.name,vp.name,focus.failed,focus.sampled);
        process.exitCode = 1;
      }
      await positions.evaluate(offsets => {
        document.activeElement?.blur();
        for (const [node,top,left] of offsets) {
          if (node.isConnected && (node.scrollTop !== top || node.scrollLeft !== left))
            node.scrollTo({top,left,behavior:"instant"});
        }
      });
      await positions.dispose();
    }
    const invisibleFocus = tabSeq.filter(t=>!t.visible || t.outside).length;
    const noFocusRing = tabSeq.filter(t=>!t.focusRing).length;

    results.pages.push({
      key: p.key, name: p.name, navMs, ...meta,
      clsNav: cls.cls, clsShifts: cls.shifts, contrast, a11y,
      tabSeqCount: tabSeq.length, invisibleFocus, noFocusRing, tabSample: tabSeq.slice(0, 6), focusReview: tabSeq.filter(t => !t.focusRing),
      responsive,
      consoleErrors: [...new Set(bucket.errors)], consoleWarnings: [...new Set(bucket.warns)].slice(0, 6), pageErrors: [...new Set(bucket.pageErrors)],
      // 显式统计 findDOMNode 弃用告警（无论落在 errors 还是 warnings），避免分类遗漏
      findDOMNode: bucket.errors.concat(bucket.warns).filter((t) => /findDOMNode/i.test(t)).length,
    });
    console.error(`[ok] ${p.name} clsNav=${cls.cls} contrastFails=${(contrast.fails || []).length} tinyTargets=${a11y?.tinyTargets.length} nav=${navMs}ms`);
    await page.close();
  }

  // 错误可见性：权限读取注入 500
  {
    const { page } = await bootPage(context);
    await page.route("**/api/auth/me*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL", message: "boom", details: {} }) }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    results.errorVisibility = await page.evaluate(() => {
      const alerts = Array.from(document.querySelectorAll(".ant-alert-error, .ant-result-error, [role='alert'], [role='status']"));
      const text = document.body.innerText || "";
      return {
        alertNodes: alerts.length,
        alertText: alerts.map((a) => (a.textContent || "").trim().slice(0, 100)).slice(0, 5),
        hasKeyword: ["失败", "错误", "重试", "加载失败"].filter((k) => text.includes(k)),
        bodySnippet: text.slice(0, 240),
      };
    });
    await page.screenshot({ path: OUT + "/shots/error-500.png" });
    await page.unroute("**/api/auth/me*");
    const retry = page.getByRole("status").getByRole("button",{name:"重新加载"});
    if (!results.errorVisibility.alertNodes || !results.errorVisibility.hasKeyword.length || !await retry.isVisible()) {
      process.exitCode = 1;
      results.errorVisibility.recovered = false;
    } else {
      await retry.click();
      await page.locator("#main-content").waitFor({state:"visible"});
      results.errorVisibility.recovered = true;
    }
    console.error(`[验收] error500 alerts=${results.errorVisibility.alertNodes} kw=${results.errorVisibility.hasKeyword}`);
    await page.close();
  }

  // 导航状态保持
  {
    const { page } = await bootPage(context);
    await page.locator(".nav-item").filter({ hasText: "业务中心" }).first().click();
    await page.waitForTimeout(1800);
    const tabNames = (await page.getByRole("tab").allTextContents()).map(name => name.trim()).filter(Boolean);
    const target = tabNames.find((n) => n.includes("分期")) || tabNames[tabNames.length - 1];
    const tab = page.getByRole("tab", { name: target }).first();
    if (target && (await tab.count())) { await tab.click(); await page.waitForTimeout(1500); }
    const activeBefore = (await page.getByRole("tab", { selected: true }).first().innerText()).trim();
    const urlBefore = page.url();
    await page.locator(".nav-item").filter({ hasText: "客户中心" }).first().click();
    await page.waitForTimeout(1200);
    await page.locator(".nav-item").filter({ hasText: "业务中心" }).first().click();
    await page.waitForTimeout(1800);
    const activeAfter = (await page.getByRole("tab", { selected: true }).first().innerText()).trim();
    results.stateRetention = { tabNames, target, activeBefore, activeAfter, kept: Boolean(target) && activeBefore === target && activeBefore === activeAfter, urlBefore, urlAfter: page.url(), urlChanged: urlBefore !== page.url() };
    if (!results.stateRetention.kept || results.stateRetention.urlChanged) process.exitCode = 1;
    console.error(`[验收] stateRetention kept=${results.stateRetention.kept} (${activeBefore} -> ${activeAfter})`);
    await page.close();
  }

  // 响应式可逆性：1440 → 375 → 1440，看导航是否恢复
  {
    const { page } = await bootPage(context);
    const keys = () => page.locator("[data-nav-key]:visible").evaluateAll(nodes=>nodes.map(n=>n.dataset.navKey));
    const before = await keys();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(1000);
    const mid = await keys();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(1200);
    const after = await keys();
    results.responsiveReversible = { navVisibleBefore: before, atMobile: mid, afterBack: after, recovered: !!before.length && !!mid.length && JSON.stringify(before) === JSON.stringify(after) };
    if (!results.responsiveReversible.recovered) process.exitCode = 1;
    await page.screenshot({ path: OUT + "/shots/responsive-back-1440.png" });
    console.error(`[验收] responsiveReversible ${before}/${mid}/${after}`);
    await page.close();
  }

  const views = results.pages.flatMap(p => Object.values(p.responsive));
  // 专项场景由模拟站负责进入，巡检只消费测量证据，不对实际站点执行写操作。
  results.states = [];
  if (process.env.UXP_STATES) {
    const report = JSON.parse(fs.readFileSync(process.env.UXP_STATES,"utf8"));
    results.states = stateViews(report,THEME,build);
  }
  Object.assign(results,summarizeViews([...views,...results.states,...results.discovered]));
  if (results.statusCounts["违规"] || results.statusCounts["未覆盖"]) {
    console.error("[巡检异常]",results.statusCounts,results.crossViewport.missing);
    process.exitCode = 1;
  }
  results.coverage = {};
  for (const { name, w } of VIEWPORTS) {
    const summary = summarizeCoverage(results.pages.map(p => p.responsive[name].boundaries),
      navigationTargets(w <= standard.viewport.narrow));
    results.coverage[name] = summary;
    if (summary.missing.length) {
      console.error("[覆盖不足]", name, summary.missing.join(", "));
      process.exitCode = 1;
    }
  }
  if (results.bootCls == null || results.pages.some(page => page.clsNav == null)) {
    console.error("[覆盖不足] 布局偏移缺测，不能按零位移通过");
    process.exitCode = 1;
  }
  await browser.close();
  fs.writeFileSync(OUT + "/result.json", JSON.stringify(results, null, 2));
  console.error("DONE");
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
