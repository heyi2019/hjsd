import { deviceOf, evaluate } from "../testing/performance/metrics.mjs";
import { chromium } from "playwright";

const tabs = width => ({
  ...(width === 1366 ? {settings: ['版本记录', '游戏知识库', 'AI 配置', '人员与团队', '角色与权限', '审计记录', '订单导入', '外观', '配置中心']} : {}),
  funds: ['资金明细', '工作室运营', '资本收支', '工资发放', '押金', '对账', '总览'],
  customers: [width <= 640 ? '合作方' : '合作方（同行/供货方/平台）', '客户需求池', '客户档案'],
  operations: ['每日经营', '经营损益', '业务分析', '订单利润', '客户分析', '游戏分析', '渠道分析', '资金与库存', '库存分析', '库龄分析', '亏损分析', '人员业绩', '业绩明细', '分润对账', '人员薪资', '投资与收益', '经营总览', '经营概况'],
  'business/inventory': ['分期与回款', '库存中心', '订单台账'],
});

// 仅在本地 E2E 构建使用。输出固定入口名称，不记录业务字段或请求参数。
const rounds = Number(process.argv[2] ?? 1);
const https = process.argv.includes("--https");
const origin = https ? "https://127.0.0.1:54388" : "http://127.0.0.1:54386";
const throttled = process.argv.includes("--4g");
const cpuRate = process.argv.includes("--cpu4") ? 4 : 1;
const listOnly = process.argv.includes("--lists");
const ledgerDetail = process.argv.includes("--ledger-detail");
const widths = process.argv.includes("--narrow-only") ? [640]
  : ledgerDetail ? [390, 640] : listOnly || process.argv.includes("--narrow") ? [390, 640, 1366] : [390, 1366];
const keyboard = process.argv.includes("--keyboard");
const press = process.argv.includes("--press");
if (press && keyboard) throw new Error("按下反馈只用于鼠标和触屏");
if (keyboard && !listOnly) throw new Error("--keyboard 需与 --lists 一起运行");
const listTabs = width => ({
  "business/inventory": ["订单台账", "库存中心", "分期与回款"],
  customers: tabs(width).customers,
  funds: tabs(width).funds.slice(0, -1),
});
const businessOnly = process.argv.includes("--business");
const balance = process.argv.includes("--balance");
if (ledgerDetail && (listOnly || balance || businessOnly)) throw new Error("台账卡片详情需单独运行");
if (balance && (listOnly || businessOnly)) throw new Error("余额核验需要完整主导航");
if (!Number.isInteger(rounds) || rounds < 1) throw new Error("需要正整数轮次");
const browser = await chromium.launch({ channel: "chrome" });
const rows = [];
try {
  for (const width of widths) {
    const mobile = width === 390;
    const compact = width <= 640; // 窄窗使用手机布局，输入仍用鼠标。
    const page = await browser.newPage({ ignoreHTTPSErrors: https, viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
    if (throttled || cpuRate > 1) {
      const session = await page.context().newCDPSession(page);
      if (cpuRate > 1) await session.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
      if (throttled) {
        await session.send("Network.enable");
        await session.send("Network.emulateNetworkConditions", {
          offline: false, latency: 110, downloadThroughput: 1500000, uploadThroughput: 600000, connectionType: "cellular4g",
        });
      }
    }
    page.setDefaultTimeout(3500);
    const touch = press && mobile ? await page.context().newCDPSession(page) : null;
    await page.addInitScript(() => localStorage.setItem("hj.access-token", "e2e-local-marker"));
    if (ledgerDetail) await page.addInitScript(installLedgerObserver);
    if (balance) await page.addInitScript(installBalanceObserver);
    if (listOnly) await page.addInitScript(installListObserver);
    const open = async path => {
      await page.goto(origin + "/#/" + path, { waitUntil: "domcontentloaded" });
      await page.locator(path === "operations" ? "[role=tab]:visible" : "[data-nav-key]:visible").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(550);
    };
    async function measure(name, locator, round, target) {
      const row = { width, name, round, throttled, cpuRate, input: keyboard ? "keyboard" : mobile ? "touch" : "mouse" };
      rows.push(row);
      try {
        await locator.waitFor({ timeout: 3500 });
        if (!target && await locator.evaluate(el => el.matches('[aria-selected=true],[aria-current=page]'))) {
          row.status = "active";
          return;
        }
        // 横向溢出的页签先由组件自身滚入视口，滚动准备时间单独排除。
        if (width <= 640 && !keyboard && !target) {
          const shift = await locator.evaluate(el => {
            const wrap = el.closest(".ant-tabs-nav-wrap");
            if (!wrap) return;
            const box = el.getBoundingClientRect();
            const bounds = wrap.getBoundingClientRect();
            if (box.left > bounds.left + 12 && box.right < bounds.right - 12) return;
            return [bounds.x + bounds.width / 2, box.y + box.height / 2, box.x - bounds.x - bounds.width / 2];
          });
          if (shift) {
            await page.mouse.move(shift[0], shift[1]);
            await page.mouse.wheel(shift[2], 0);
            await page.waitForTimeout(400);
          }
        }
        await locator.evaluate((el, { selector, keyboard }) => {
          window.result = null;
          const id = el.id;
          const nav = el.dataset.navKey;
          const activeSlot = () => document.querySelector("#main-content .page-slot.page-enter");
          const previousSlot = nav && activeSlot();
          const visible = node => node?.getClientRects().length && !node.closest('[hidden],[aria-hidden=true]');
          const selected = () => {
            if (nav) {
              const link = document.querySelector(`[data-nav-key="${CSS.escape(nav)}"][aria-current=page]`);
              const slot = activeSlot();
              return visible(link) && slot !== previousSlot && visible(slot);
            }
            const tab = id ? document.getElementById(id) : el;
            if (!tab?.matches("[aria-selected=true]")) return false;
            const panel = tab.getAttribute("aria-controls");
            return panel && visible(document.getElementById(panel));
          };
          el.addEventListener(keyboard ? "keydown" : "click", () => {
            const start = performance.now();
            if (nav === "funds") window.observeBalance?.(start);
            window.observeOrder?.(el, start);
            window.observeList?.(id, start);
            const poll = () => {
              const done = selector
                ? [...document.querySelectorAll(selector)].some(n => n.getClientRects().length)
                : selected();
              if (done) requestAnimationFrame(() => { window.result = Math.round(performance.now() - start); });
              else if (performance.now() - start < 3000) requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          }, { capture: true, once: true });
          // 聚焦后 rc-tabs 会加入读屏位置提示，不能再用聚焦前的完整名称重新定位。
          if (keyboard) {
            el.focus();
            if (document.activeElement !== el) throw new Error("页签未获得焦点");
          }
        }, { selector: target, keyboard });
        if (press) {
          await locator.scrollIntoViewIfNeeded();
          if (!mobile) {
            await locator.hover();
            await page.waitForTimeout(350);
          }
          const { point, geometry } = await locator.evaluate(armPress);
          row.geometry = geometry;
          if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
          else await page.mouse.down();
          try {
            await page.waitForTimeout(150);
            row.pressMs = await page.evaluate(() => window.pressMs);
            row.pressGrade = evaluate("press", deviceOf(width), row.pressMs);
            row.feedback = row.pressMs == null ? "missing" : row.pressGrade.excess > 0 ? "slow" : "ok";
          } finally {
            if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            else await page.mouse.up();
          }
          if (await page.locator("[data-touch-pressed]").count()) row.feedback = "stuck";
        } else if (keyboard) {
          await page.keyboard.press("Enter");
        } else if (mobile) await locator.tap();
        else await locator.click();
        await page.waitForFunction(() => window.result !== null);
        row.ms = await page.evaluate(() => window.result);
        row.grade = evaluate(ledgerDetail ? "dialog" : "navigation", deviceOf(width), row.ms);
        row.status = row.grade.excess > 0 ? "slow" : "ok";
        if (ledgerDetail) {
          const result = await page.waitForFunction(() => window.orderTimes?.sectionsMs != null, null, { timeout: 6000 });
          await result.dispose();
          Object.assign(row, await page.evaluate(() => window.orderTimes));
        }
        if (balance && name === "funds") {
          const result = await page.waitForFunction(() => window.balanceResult, null, { timeout: 6000 });
          Object.assign(row, await result.jsonValue());
        }
        if (listOnly) {
          const result = await page.waitForFunction(() => window.listResult, null, { timeout: 6000 });
          Object.assign(row, await result.jsonValue());
          row.listGrade = evaluate("firstRow", deviceOf(width), row.listMs);
          if (row.status === "ok" && row.listGrade.excess > 0) row.status = "slow-list";
        }
        await page.waitForTimeout(350);
      } catch (error) {
        row.reason = error.message.split(":")[0];
        row.status = await locator.isVisible() ? "timeout" : "missing";
      }
    }
    for (let round = 1; round <= rounds; round++) {
      if (listOnly) {
        for (const [path, labels] of Object.entries(listTabs(width))) {
          await open(path);
          for (const label of labels) {
            await measure(path + "/" + label, page.getByRole("tab", { name: label, exact: true }).first(), round);
          }
        }
        continue;
      }
      if (ledgerDetail) {
        await page.goto("about:blank");
        await open("business/ledger");
        await measure("订单台账展开", page.locator(".orders-h5-row .h5-card-trigger:enabled").first(), round, ".orders-ledger-h5-detail");
        continue;
      }
      await open("workbench");
      const centers = compact ? ["business","customers","funds","me","workbench"] : ["business","customers","funds","operations","settings","workbench"];
      for (const key of businessOnly ? ["business"] : centers) {
        await measure(key, page.locator('[data-nav-key="' + key + '"]:visible').first(), round);
      }
      if (balance) continue;
      for (const [path, labels] of Object.entries(tabs(width))) {
        if (businessOnly && path !== "business/inventory") continue;
        await open(path);
        for (const label of labels) await measure(path + "/" + label, page.getByRole("tab", { name: label, exact: true }).first(), round);
      }
      await open("business/ledger");
      const cell = page.locator(compact ? ".orders-h5-row .h5-card-trigger:enabled" :
        ".orders-ledger tr.ant-table-row:visible td:not(.ant-table-cell-fix-right)").first();
      const detail = compact ? ".orders-ledger-h5-detail" : ".orders-ledger tr.ant-table-expanded-row";
      await measure("订单台账展开", cell, round, detail);
      // 桌面保留展开状态，下一轮点击同一行会执行收起。每次展开后验证收起再继续。
      if (!compact && await page.locator(detail + ":visible").count()) {
        try {
          await cell.click();
          await page.locator(detail + ":visible").waitFor({ state: "hidden" });
        } catch (error) {
          rows.push({ width, name: "订单台账收起", round, status: "timeout", reason: error.name });
        }
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
  console.log(JSON.stringify(rows.sort((a,b) => (b.ms ?? -1) - (a.ms ?? -1)), null, 2));
}
if (press && rows.some(r => r.feedback === "missing" || r.feedback === "stuck")) process.exitCode = 1;
if (rows.some(r => r.status === "timeout" || r.status === "missing") || !rows.some(r => r.ms != null)) process.exitCode = 1;

// 在当前选中的页签内查找，不采集字段值、订单号或接口参数。
function armPress(el) {
  window.pressMs = null;
  const box = el.getBoundingClientRect();
  const nodes = [el, el.closest(".h5-card-button--linked"), el.closest(".ant-tabs-tab"), el.querySelector(".nav-item__icon")].filter(Boolean);
  const appearance = () => nodes.map(node => {
    const style = getComputedStyle(node);
    return [style.transform, style.opacity, style.backgroundColor, style.color, style.filter].join("/");
  }).join("|");
  const initial = appearance();
  el.addEventListener("pointerdown", event => {
    const start = event.timeStamp;
    function check() {
      if ((el.matches(":active") || el.closest("[data-touch-pressed]")) && appearance() !== initial) {
        window.pressMs = Math.round(performance.now() - start);
      } else if (performance.now() - start < 150) requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  }, { once: true, capture: true });
  return {
    point: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    geometry: {
      font: getComputedStyle(el).fontSize, gap: getComputedStyle(el.parentElement).gap,
      width: Math.round(box.width), height: Math.round(box.height),
      overflow: document.documentElement.scrollWidth - innerWidth,
    },
  };
}

function installLedgerObserver() {
  window.observeOrder = (el, start) => {
    const number = el.textContent.match(/(?:HS|DG|TH)\d+/)?.[0];
    const times = window.orderTimes = {};
    const poll = () => {
      const elapsed = Math.round(performance.now() - start);
      const page = document.querySelector(".orders-ledger-h5-detail");
      const summary = page?.querySelector(".h5-account-summary");
      if (number && summary?.getClientRects().length && summary.innerText.match(/(?:HS|DG|TH)\d+/)?.[0] === number
        && /¥[+-]?[\d,]+/.test(summary.innerText)) {
        times.summaryMs ??= elapsed;
        if (page.querySelector(".h5-order-sections[aria-busy=false]")?.getClientRects().length) {
          times.sectionsMs = elapsed;
          return;
        }
      }
      if (elapsed < 5500) requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  };
}

function installBalanceObserver() {
  performance.setResourceTimingBufferSize(5000);
  let pressed;
  document.addEventListener("pointerdown", event => {
    if (event.target.closest('[data-nav-key="funds"]')) pressed = performance.now();
  }, true);
  window.observeBalance = start => {
    window.balanceResult = null;
    const from = pressed ?? start;
    const poll = () => {
      const section = document.querySelector('section[aria-label="资金构成"]');
      const action = section && [...section.querySelectorAll('button,[role="button"]')].find(el =>
        el.getAttribute("aria-label") === "查看可用余额明细" || el.textContent.includes("可用余额"));
      if (action?.getClientRects().length && !action.closest('[hidden],[inert],[aria-busy=true],[aria-hidden=true],:disabled')
        && /[0-9]/.test((action.querySelector(".ui-stat__value") ?? action).textContent)) {
        const reads = performance.getEntriesByType("resource").filter(entry =>
          entry.startTime >= from && new URL(entry.name).pathname.endsWith("/finance/overview"));
        if (reads.length) {
          window.balanceResult = { balanceMs: Math.round(performance.now() - start), overviewReads: reads.length };
          return;
        }
      }
      if (performance.now() - start < 5500) requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  };
}

function installListObserver() {
  performance.setResourceTimingBufferSize(5000);
  const account = ".account-check-panel .account-check__row, .account-check-panel .h5-check-summary";
  const row = account + ", .ui-datatable tr.ant-table-row[data-row-key], .h5-card-list .h5-card-button";
  const empty = ".ui-datatable__empty, .h5-card-list .h5-empty-state";
  const pending = '[hidden],[aria-hidden=true],[aria-busy=true],.ant-spin-blur,[role=alert],.studio-comparison';
  let frame;
  function visibleInViewport(node) {
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = node.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;
    return node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  }
  window.observeList = (id, start) => {
    cancelAnimationFrame(frame);
    window.listResult = null;
    let candidate;
    const poll = () => {
      const tab = document.getElementById(id);
      const panel = tab?.matches("[aria-selected=true]") && document.getElementById(tab.getAttribute("aria-controls"));
      const first = panel && [...panel.querySelectorAll(row + ", " + empty)].find(el => {
        if (el.closest(pending) || !el.getClientRects().length || !el.innerText.trim()) return false;
        return !el.matches(empty) || !/失败|重试|没有可显示的列|加载中|不可用|重新加载/.test(el.innerText);
      });
      // 首行被挡住时不能用后面的行代替。两帧都要检查视口和实际命中。
      const node = first && visibleInViewport(first) ? first : null;
      const elapsed = performance.now() - start;
      if (node && node === candidate) {
        // 仅计入本次点击后至首行可见之间完成的请求，不输出接口、参数或字段。
        const resources = performance.getEntriesByType("resource").filter(r => r.responseEnd >= start);
        const intervals = pattern => resources.filter(r => pattern.test(new URL(r.name).pathname))
          .map(r => [Math.round(r.startTime - start), Math.round(r.responseEnd - start)]);
        window.listResult = {
          listMs: Math.round(elapsed), content: node.matches(account) ? "account" : node.matches(empty) ? "empty" : "row",
          apiIntervals: intervals(/^\/api\//), moduleIntervals: intervals(/\.(js|css)$/),
          protocol: performance.getEntriesByType("navigation")[0]?.nextHopProtocol,
        };
        return;
      }
      candidate = node;
      if (elapsed < 5500) frame = requestAnimationFrame(poll);
    };
    frame = requestAnimationFrame(poll);
  };
}
