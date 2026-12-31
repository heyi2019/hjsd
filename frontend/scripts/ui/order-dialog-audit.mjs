import { deviceOf, evaluate } from "../testing/performance/metrics.mjs";
import { chromium } from "playwright";

// 仅使用本地 E2E 身份。订单编号只在页面内核对，输出不含业务字段。
const rounds = Number(process.argv[2] ?? 1);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error("需要正整数轮次");
const inspectSections = process.argv.includes("--sections");
const commission = process.argv.includes("--commission");
const cashflow = process.argv.includes("--cashflow");
const customer = process.argv.includes("--customer");
const counterparty = process.argv.includes("--counterparty");
const transit = process.argv.includes("--transit");
const installment = process.argv.includes("--installment");
const occupation = transit ? "在途成本" : installment ? "分期资金占用" : null;
const profile = customer || counterparty;
if ([commission, cashflow, customer, counterparty, transit, installment].filter(Boolean).length > 1) throw new Error("每次只测一个订单来源");
const profileIndex = Number(process.argv.find(arg => arg.startsWith("--profile-index="))?.split("=")[1] ?? 0);
if (!Number.isSafeInteger(profileIndex) || profileIndex < 0) throw new Error("档案序号从 0 开始");
const unbound = process.argv.includes("--unbound");
const serviceError = process.argv.includes("--service-error");
const repeatOrder = process.argv.includes("--repeat");
const switchOrder = process.argv.includes("--switch");
if (switchOrder && repeatOrder) throw new Error("换单和重开分别测量");
if ((switchOrder || repeatOrder) && (commission || profile || cashflow || occupation)) throw new Error("换单和重开巡检仅用于经营中心");
if ((unbound || serviceError) && (unbound === serviceError || switchOrder || repeatOrder || commission || profile || occupation || cashflow || inspectSections)) {
  throw new Error("历史订单和服务错误分别使用经营中心入口，不与分区或其他模式混用");
}
const saveData = process.argv.includes("--save-data");
const throttled = process.argv.includes("--4g");
const lastRow = process.argv.includes("--last-row");
const cpuRate = process.argv.includes("--cpu4") ? 4 : 1;
const widths = process.argv.includes("--narrow-only") ? [640]
  : process.argv.includes("--narrow") ? [390, 640, 1366] : [390, 1366];
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of widths) {
    const mobile = width === 390;
    for (let round = 1; round <= rounds; round++) {
      const page = await browser.newPage({
        viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
      });
      const activate = locator => mobile ? locator.tap() : locator.click();
      const result = { width, round, cpuRate, lastRow, cashflow, commission, saveData, throttled, ...(occupation && { occupation }), ...(profile && { profileIndex, counterparty }) };
      let delayed;
      const routed = cashflow && width <= 640;
      const detail = routed ? ".orders-ledger-h5-detail" : ".order-detail-dialog";
      const back = routed ? ".h5-drilldown-page__back" : "button.ant-modal-close";
      page.setDefaultTimeout(5000);
      try {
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
        await page.addInitScript(() => {
          performance.setResourceTimingBufferSize(2000);
          localStorage.setItem("hj.access-token", "e2e-local-marker");
        });
        if (saveData) await page.addInitScript(() => {
          Object.defineProperty(navigator.connection, "saveData", { get: () => true });
        });
        let groups;
        let linkSelector = ".order-profit-records button:visible";
        if (commission) {
          result.stage = "分润对账";
          const [response] = await Promise.all([
            page.waitForResponse(res => new URL(res.url()).pathname === "/api/reports/commission" && res.ok()),
            page.goto("http://127.0.0.1:54386/#/operations?tab=commission&period=all", { waitUntil: "domcontentloaded" }),
          ]);
          groups = (await response.json()).order_groups;
          linkSelector = ".commission-records button:visible";
        } else if (occupation) {
          result.stage = occupation;
          await page.goto("http://127.0.0.1:54386/#/funds?tab=overview", { waitUntil: "domcontentloaded" });
          const name = width > 640 ? `查看${occupation}明细` : new RegExp(occupation);
          await activate(page.locator('section[aria-label="资金构成"]').getByRole("button", { name }).first());
          linkSelector = "[role=dialog] .funds-order-link:visible";
          const empty = page.getByText("当前没有占用订单", { exact: true });
          await page.locator(linkSelector).or(empty).first().waitFor();
          if (await empty.isVisible()) {
            result.stage = "无占用订单";
            throw new Error("无占用订单");
          }
        } else if (profile) {
          result.stage = counterparty ? "合作方档案" : "客户档案";
          await page.goto("http://127.0.0.1:54386/#/customers" + (counterparty ? "?tab=counterparties" : ""), { waitUntil: "domcontentloaded" });
          const profiles = page.locator(width <= 640
            ? "button.h5-party-row:enabled, .h5-party-row .h5-card-trigger:enabled"
            : counterparty ? ".party-name a:visible" : ".customer-table .profile-identity a");
          await activate(profiles.nth(profileIndex));
          result.stage = "关联订单";
          const table = counterparty && width > 640 ? ".customer-detail-drawer .ant-table-tbody" : ".h5-customer-detail__orders";
          linkSelector = table + " button[aria-haspopup=dialog]:visible";
          if (counterparty) {
            const empty = page.getByText("暂无成单明细", { exact: true });
            await page.locator(linkSelector).or(empty).first().waitFor();
            if (await empty.isVisible()) {
              result.stage = "合作方无成单明细";
              throw new Error("请选择有关联订单的档案");
            }
          } else {
            await page.locator(table).first().waitFor();
          }
        } else if (cashflow) {
          result.stage = "资金明细";
          await page.goto("http://127.0.0.1:54386/#/funds?tab=cashflows", { waitUntil: "domcontentloaded" });
          await page.locator(".finance-cashflow .ant-table-row").first().waitFor();
          linkSelector = routed ? '.finance-cashflow a[href*="ledger"]:visible' : ".finance-cashflow .cashflow-identifier button:visible";
          if (routed && !await page.locator(linkSelector).count()) {
            const toggles = page.locator(".finance-cashflow .h5-record__toggle");
            await activate(lastRow ? toggles.last() : toggles.first());
          }
        } else {
          await page.goto("http://127.0.0.1:54386/#/operations", { waitUntil: "domcontentloaded" });
          result.stage = "每日经营";
          await activate(page.getByRole("tab", { name: "每日经营", exact: true }));
          result.stage = "全部期间";
          await activate(page.locator(".daily-report").getByText(/^(查看全部时间|全部)$/).filter({ visible: true }).first());
          result.stage = "已核算订单";
          await activate(page.locator(".daily-records button:visible").filter({ hasText: /^[-+¥]?[\d,.]+$/ }).first());
        }
        result.stage = "订单号";
        const links = page.locator(linkSelector).filter({ hasText: commission ? /^(HS|TH|DG)\d+(?:（[^）]+）)?$/ : /^(HS|TH|DG)\d+$/ });
        const link = lastRow ? links.last() : links.first();
        await link.waitFor();
        result.rowCount = await links.count();
        if (commission) {
          const number = (await link.innerText()).trim().split("（", 1)[0];
          const id = groups.find(row => row.order_no === number)?.order_id;
          if (!id) throw new Error("分润列表与订单编号不匹配");
          await page.evaluate(id => { window.expectedOrderPath = "/api/orders/" + id; }, id);
        }
        if (repeatOrder) {
          result.stage = "重开前首次查看";
          await link.evaluate(button => button.addEventListener("click", () => {
            window.orderStart = performance.now();
            window.orderMetrics = {};
          }, { once: true, capture: true }));
          await activate(link);
          const first = page.locator(detail);
          await first.locator('[aria-label="订单摘要"]:not([aria-busy])').first().waitFor();
          await first.locator(".h5-order-sections[aria-busy=false], .order-detail-design__tabs [role=tab][aria-selected=true]").first().waitFor();
          if (inspectSections) await checkSections(page, width <= 640, activate, {}, detail);
          await activate(first.locator(back));
          await first.waitFor({ state: "hidden" });
          await page.evaluate(() => { window.financeStart = undefined; window.orderStart = undefined; });
          result.repeated = true;
        }
        if (switchOrder) {
          result.stage = "换单前打开";
          if (result.rowCount < 2) throw new Error("需要两笔已核算订单");
          delayed = await holdFirstOrder(page, lastRow ? links.first() : links.last(), link, activate, detail);
        }
        await link.scrollIntoViewIfNeeded();
        if (saveData) {
          await page.waitForTimeout(3000);
          result.beforeClick = await page.evaluate(() => {
            if (!navigator.connection.saveData) throw new Error("省流模拟失败");
            const assets = performance.getEntriesByType("resource").filter(entry =>
              new URL(entry.name).pathname.endsWith(".js"));
            return { scripts: assets.length, bytes: assets.reduce((n, entry) => n + entry.encodedBodySize, 0) };
          });
        }
        if (unbound || serviceError) {
          result.stage = serviceError ? "模拟服务故障" : "模拟未绑定";
          await checkFallback(page, link, activate, result, detail);
          result.stage = "完成";
          continue;
        }
        await link.evaluate((button, { detail, back }) => {
          const label = button.textContent.trim();
          const number = label.split("（", 1)[0];
          let top;
          window.returnState = () => ({
            connected: button.isConnected,
            sameOrder: button.textContent.trim() === label,
            offset: Math.round(button.getBoundingClientRect().top - top),
            modalVisible: Boolean(document.querySelector(detail)?.getClientRects().length),
          });
          window.verifyOrderReturn = () => button.isConnected && button.textContent.trim() === label &&
            Math.abs(button.getBoundingClientRect().top - top) <= 1;
          const times = window.orderMetrics = {};
          button.addEventListener("click", () => {
            const start = performance.now();
            window.orderStart = start;
            top = button.getBoundingClientRect().top;
            const pending = new Set();
            function mark(key) {
              if (pending.has(key)) return;
              pending.add(key);
              requestAnimationFrame(() => { times[key] = Math.round(performance.now() - start); });
            }
            function frame() {
              const modal = document.querySelector(detail);
              const close = modal?.querySelector(back + ":enabled");
              if (close?.getClientRects().length && modal.innerText.includes("订单详情")) mark("dialog");
              const summary = modal?.querySelector('[aria-label="订单摘要"]');
              if (summary?.getClientRects().length && summary.innerText.includes(number) &&
                  [...summary.querySelectorAll("strong")].some(el => el.innerText.trim() &&
                    !el.innerText.includes(number) && el.innerText.trim() !== "—")) {
                mark("summary");
                if (!summary.hasAttribute("aria-busy")) {
                  mark("freshSummary");
                  if (modal.querySelector('.h5-order-sections[aria-busy=false], .order-detail-design__tabs [role=tab][aria-selected=true]')?.getClientRects().length) mark("sections");
                }
              }
              if (performance.now() - start < 4500 && pending.size < 4) requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
          }, { once: true, capture: true });
        }, { detail, back });
        await activate(link);
        result.stage = "弹窗与摘要";
        await page.waitForFunction(() => window.orderMetrics.dialog != null && window.orderMetrics.sections != null);
        if (delayed) {
          result.stage = "旧响应晚到";
          await delayed.release();
          result.switched = await page.evaluate(() => window.verifySwitch());
          if (!result.switched) throw new Error("换单后摘要不一致");
        }
        if (inspectSections) await checkSections(page, width <= 640, activate, result, detail);
        if (delayed && !await page.evaluate(() => window.verifySwitch())) {
          result.stage = "分区展开后换单异常";
          throw new Error("订单摘要发生变化");
        }
        result.stage = "返回";
        const close = page.locator(detail + " " + back);
        await close.evaluate((button, detail) => button.addEventListener("click", () => {
          const start = performance.now();
          function check() {
            if (!document.querySelector(detail)?.getClientRects().length && window.verifyOrderReturn()) {
              requestAnimationFrame(() => { window.orderMetrics.close = Math.round(performance.now() - start); });
            } else if (performance.now() - start < 4500) requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        }, { capture: true, once: true }), detail);
        await activate(close);
        await page.waitForFunction(() => window.orderMetrics.close != null);
        await page.locator(detail).waitFor({ state: "hidden" });
        await link.waitFor();
        result.geometry = await link.evaluate(button => {
          const box = button.getBoundingClientRect();
          return {
            width: Math.round(box.width), height: Math.round(box.height),
            font: getComputedStyle(button).fontSize, gap: getComputedStyle(button.parentElement).gap,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        if (inspectSections && await page.evaluate(() => performance.getEntriesByType("resource").filter(entry =>
          entry.startTime >= window.orderStart && new URL(entry.name).pathname.endsWith("/cashflow-details")).length !== 1)) {
          result.stage = "资金明细重复读取";
          throw new Error("资金明细重复读取");
        }
        result.stage = "完成";
      } catch (error) {
        result.error = error.name;
        if (result.stage === "返回") result.returnState = await page.evaluate(() => window.returnState());
        process.exitCode = 1;
      } finally {
        Object.assign(result, await page.evaluate(routed => {
          const metrics = window.orderMetrics;
          if (window.orderStart == null) return metrics;
          const resources = performance.getEntriesByType("resource");
          const earlyOrderReads = resources.filter(entry => entry.startTime < window.orderStart &&
            /\/(ledger-row|execution-detail)$/.test(new URL(entry.name).pathname)).length;
          const paths = resources.filter(entry => entry.startTime >= window.orderStart);
          const reads = paths.filter(entry => new URL(entry.name).pathname.endsWith("/execution-detail"));
          const ledger = paths.filter(entry => new URL(entry.name).pathname.endsWith("/ledger-row"));
          const scripts = paths.filter(entry => new URL(entry.name).pathname.endsWith(".js") &&
            entry.startTime < window.orderStart + metrics.dialog);
          const last = reads.at(-1);
          const orderPath = entry => new URL(entry.name).pathname.split("/").slice(0, -1).join("/");
          const orderReads = paths.filter(entry => /\/(ledger-row|cashflow-details)$/.test(new URL(entry.name).pathname));
          const sameOrder = !!last && (!window.expectedOrderPath || orderPath(last) === window.expectedOrderPath) &&
            orderReads.every(entry => orderPath(entry) === orderPath(last));
          const previous = resources.filter(entry => entry.startTime < window.orderStart &&
            new URL(entry.name).pathname.endsWith("/execution-detail"));
          const reopened = last && previous.length === 1 && orderPath(previous[0]) === orderPath(last);
          const priorLedger = last && resources.find(entry => entry.responseEnd <= window.orderStart &&
            new URL(entry.name).pathname.endsWith("/ledger-row") && orderPath(entry) === orderPath(last));
          const priorLedgerAge = priorLedger ? window.orderStart - priorLedger.responseEnd : null;
          // 资金明细直达的手机摘要取自台账单行，执行详情返回后才能展示业务分区。
          const summaryRead = routed ? ledger.at(-1) : last;
          return { ...metrics, sameOrder, earlyOrderReads,
            ...(previous.length && { reopened, priorLedgerAge }), requests: reads.length,
            ledgerReads: ledger.length,
            ledgerEnd: ledger.length ? Math.round(ledger.at(-1).responseEnd - window.orderStart) : null,
            openingScripts: scripts.length,
            openingBytes: scripts.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
            listReads: paths.filter(entry => ["/api/orders", "/api/orders/ledger-summary"].includes(new URL(entry.name).pathname)).length,
            ...(last && {
            requestStart: Math.round(last.startTime - window.orderStart),
            queueMs: Math.round(last.requestStart - last.startTime),
            firstByteMs: Math.round(last.responseStart - last.requestStart),
            concurrentScripts: resources.filter(entry => new URL(entry.name).pathname.endsWith(".js") &&
              entry.startTime < last.requestStart && entry.responseEnd > last.startTime).length,
            requestMs: Math.round(last.duration), bytes: last.encodedBodySize,
            afterResponse: metrics.freshSummary == null || !summaryRead ? undefined :
              Math.round(metrics.freshSummary - (summaryRead.responseEnd - window.orderStart)),
            sectionsAfterExecution: metrics.sections == null ? undefined :
              Math.round(metrics.sections - (last.responseEnd - window.orderStart)),
          }) };
        }, routed));
        if (!result.error && !serviceError && !unbound && result.requests !== 1) {
          result.stage = "执行详情请求次数异常";
          result.error = "RequestCountError";
          process.exitCode = 1;
        }
        if (commission && !result.error && !result.sameOrder) {
          result.stage = "分润来源与详情订单不一致";
          result.error = "OrderReadError";
          process.exitCode = 1;
        }
        // 同一会话立即重开时，台账单行可复用三秒内的同订单结果。执行详情和资金仍须重新读取。
        const recentLedger = repeatOrder && width <= 640 && result.reopened && result.ledgerReads === 0 &&
          result.priorLedgerAge != null && result.priorLedgerAge < 3000;
        if (!result.error && (switchOrder || repeatOrder) && (!result.sameOrder || result.reopened !== repeatOrder ||
          (!recentLedger && result.ledgerReads !== Number(width <= 640)))) {
          result.stage = "订单分区取数不一致";
          result.error = "OrderReadError";
          process.exitCode = 1;
        }
        if (!result.error && (cashflow || profile || occupation) &&
            (result.earlyOrderReads || result.listReads || result.ledgerReads !== Number(width <= 640))) {
          result.stage = occupation ? "占用订单取数异常" : profile ? "档案关联订单取数异常" : "资金明细直达订单取数异常";
          result.error = "RequestCountError";
          process.exitCode = 1;
        }
        if (!result.error && result.dialog != null) {
          result.grades = {
            dialog: evaluate("dialog", deviceOf(width), result.dialog),
            summary: evaluate("summary", deviceOf(width), result.summary),
            detail: evaluate("detail", deviceOf(width), result.sections),
          };
        }
        console.log(JSON.stringify(result));
        delayed?.cancel();
        await page.context().close();
      }
    }
  }
} finally {
  await browser.close();
}

// PC 默认显示收支。手机只在明确展开后读取，收起再打开不应重复发请求。
async function checkSections(page, mobile, activate, result, detail) {
  const modal = page.locator(detail);
  const body = key => modal.locator(".order-detail__section--" + key);
  const trigger = key => body(key).locator("details.h5-order-disclosure > summary");
  const measure = async (button, key, selector) => {
    await button.evaluate((el, { key, selector, detail }) => {
      el.addEventListener("click", () => {
        const start = performance.now();
        if (key === "finance") window.financeStart = start;
        const frame = () => {
          const content = document.querySelector(detail + " " + selector);
          if (content?.getClientRects().length && content.innerText.trim()) {
            requestAnimationFrame(() => { window.orderMetrics[key] = Math.round(performance.now() - start); });
          } else if (performance.now() - start < 4500) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, { once: true, capture: true });
    }, { key, selector, detail });
    await activate(button);
    await page.waitForFunction(name => window.orderMetrics[name] != null, key);
  };
  result.stage = "资金明细";
  const keys = ["finance", "operation", "delivery", "party"];
  if (mobile) {
    for (const key of keys) {
      if (await trigger(key).evaluate(el => el.parentElement.open)) throw new Error("默认展开");
    }
    await measure(trigger("finance"), "finance", "details[open] .cashflow-details");
  }
  await page.waitForFunction(detail => {
    const panel = document.querySelector(detail + " .cashflow-details");
    const table = panel?.querySelector(".cashflow-details-table");
    if (!table?.getClientRects().length || panel.querySelector('[role="alert"], [aria-busy=true], .ant-spin-spinning')) return false;
    const row = table.querySelector('[role=listitem], tr[data-row-key]');
    if (!row?.innerText.trim() && !table.innerText.includes("暂无资金明细")) return false;
    const edits = [...table.querySelectorAll("button")].filter(el => el.innerText.replace(/\s/g, "") === "编辑");
    if (edits.some(el => el.disabled || !el.getClientRects().length)) return false;
    const metrics = window.orderMetrics;
    if (metrics.cashflowReady != null) return true;
    const start = window.financeStart ?? window.orderStart;
    metrics.editAvailable = edits.length > 0;
    metrics.cashflowEmpty = !row;
    requestAnimationFrame(() => { metrics.cashflowReady ??= Math.round(performance.now() - start); });
    return false;
  }, detail);
  if (mobile) {
    await activate(trigger("finance"));
    await body("finance").locator(".cashflow-details").waitFor({ state: "hidden" });
    await measure(trigger("finance"), "financeAgain", "details[open] .cashflow-details-table");
  }
  Object.assign(result, await page.evaluate(() => {
    const reads = performance.getEntriesByType("resource").filter(entry =>
      entry.startTime >= window.orderStart && new URL(entry.name).pathname.endsWith("/cashflow-details"));
    const start = window.financeStart ?? window.orderStart;
    return {
      cashflowRequests: reads.length,
      cashflowStart: reads.length ? Math.round(reads[0].startTime - start) : null,
      cashflowMs: reads.length ? Math.round(reads[0].duration) : null,
    };
  }));
  if (result.cashflowRequests !== 1 || result.cashflowStart == null || result.cashflowStart < 0) throw new Error("明细请求时机或次数异常");
  for (const [key, label, target] of [
    ["operation", "运营记录", ".order-operation-table"],
    ["delivery", "交付与参与方", ".order-detail__meta"],
    ["party", "参与方信息", ".order-detail__meta"],
  ]) {
    result.stage = key;
    const selector = ".order-detail__section--" + key + " " + target;
    if (!mobile && key === "party") await modal.locator(selector).waitFor({ state: "visible" });
    else await measure(mobile ? trigger(key) : modal.getByRole("tab", { name: label, exact: true }), key, selector);
  }
}

// 让上一笔真实执行详情在下一笔分区就绪后才返回。编号只在浏览器内比对。
async function holdFirstOrder(page, first, next, activate, detail) {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const pattern = /\/orders\/\d+\/execution-detail(?:\?|$)/;
  const timeout = setTimeout(resume, 12000);
  let held;
  const cancel = () => { clearTimeout(timeout); resume(); };
  try {
    await page.route(pattern, async route => {
      const response = await route.fetch({ timeout: 5000 });
      await gate;
      await route.fulfill({ response }).catch(() => {});
    }, { times: 1 });
    await first.evaluate((button, detail) => {
      const previous = button.textContent.trim();
      const summary = () => document.querySelector(detail + ' [aria-label="订单摘要"]');
      const hasOrder = number => [...(summary()?.querySelectorAll("strong") ?? [])]
        .some(field => field.textContent.trim() === number);
      window.firstPreview = () => hasOrder(previous);
      window.watchSwitch = target => {
        const expected = target.textContent.trim();
        if (previous === expected) throw new Error("需要两个不同的订单号");
        let stale = false;
        function check() {
          const current = summary();
          if (current?.getClientRects().length && hasOrder(previous)) stale = true;
          if (!window.orderMetrics?.close) requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
        window.verifySwitch = () => !stale && hasOrder(expected) &&
          !summary().hasAttribute("aria-busy");
      };
    }, detail);
    [held] = await Promise.all([page.waitForRequest(pattern), activate(first)]);
    await page.waitForFunction(() => window.firstPreview());
    await activate(page.locator(detail + " button.ant-modal-close"));
    await page.locator(detail).waitFor({ state: "hidden" });
    await next.evaluate(button => window.watchSwitch(button));
    return {
      cancel,
      async release() {
        // 等第二笔已展示后再放行，缺失旧响应或超时自动放行均不算通过。
        const response = page.waitForResponse(r => r.request() === held);
        cancel();
        const late = await response;
        if (!late.ok() || await late.finished()) throw new Error("旧订单响应异常");
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      },
    };
  } catch (error) {
    cancel();
    throw error;
  }
}

// 仅本机模拟后端错误。虚构订单内容不向服务端提交，模拟耗时与真实订单分开统计。
async function checkFallback(page, link, activate, result, detail) {
  let requested;
  result.simulation = serviceError ? "503" : "unbound";
  result.executionReads = result.fallbackReads = 0;
  await page.route(/\/api\/orders\/\d+(?:\/execution-detail)?(?:\?|$)/, async route => {
    const url = new URL(route.request().url());
    const id = Number(url.pathname.split("/")[3]);
    if (url.pathname.endsWith("/execution-detail")) {
      result.executionReads++;
      requested = id;
      await route.fulfill({ status: serviceError ? 503 : 404, json: serviceError
        ? { code: "BACKEND_UNAVAILABLE", message: "服务暂时不可用" }
        : { code: "RESOURCE_NOT_FOUND", message: "订单未关联库存账号" } });
    } else {
      result.fallbackReads++;
      result.sameOrder = id === requested;
      await new Promise(resolve => setTimeout(resolve, 250));
      await route.fulfill({ json: { id, account_id: null, order_type: "HS", trade_date: "2025-01-02",
        note: "历史单巡检样本", events: [], cashflows: [], rebates: [] } });
    }
  });
  await link.evaluate((button, detail) => {
    button.addEventListener("click", () => {
      const start = performance.now();
      function frame() {
        const modal = document.querySelector(detail);
        const text = modal?.innerText ?? "";
        const historical = text.includes("该订单未关联库存账号") && text.includes("历史单巡检样本") && text.includes("2025-01-02");
        const retry = text.includes("服务暂时不可用") && [...modal.querySelectorAll("button:enabled")].some(b => b.innerText.includes("重新加载"));
        if (historical || retry) {
          window.fallbackResult = { historical, retry, ready: Math.round(performance.now() - start) };
        } else if (performance.now() - start < 4800) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }, { capture: true, once: true });
  }, detail);
  await activate(link);
  await page.waitForFunction(() => window.fallbackResult);
  Object.assign(result, await page.evaluate(() => window.fallbackResult));
  if (result.historical !== unbound || result.retry !== serviceError || result.executionReads !== 1 ||
      result.fallbackReads !== Number(unbound) || (unbound && !result.sameOrder)) throw new Error("回退路径错误");
  await activate(page.locator(detail + " button.ant-modal-close"));
  await page.locator(detail).waitFor({ state: "hidden" });
  await link.waitFor();
}
