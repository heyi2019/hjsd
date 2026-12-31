import { chromium } from "playwright";

const rounds = Number(process.argv[2] ?? 1);
const account = process.argv.includes("--account");
const direct = process.argv.includes("--direct");
const https = process.argv.includes("--https");
const origin = https ? "https://127.0.0.1:54388" : "http://127.0.0.1:54386";
if (direct && account) throw new Error("直达与账户下钻分别测量");
const afterIdle = process.argv.includes("--after-idle");
if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("需要正整数轮次");
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (let round = 1; round <= rounds; round++) {
    for (const width of [390, 640, 1366]) {
      const mobile = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile, ignoreHTTPSErrors: https, serviceWorkers: "block" });
      const activate = locator => mobile ? locator.tap() : locator.click();
      page.setDefaultTimeout(6000);
      const labels = account ? ["可用余额"] : ["在途成本", "分期资金占用", "可用余额"];
      if (round % 2 === 0) labels.reverse();
      let stage = "入口";
      try {
        const session = await page.context().newCDPSession(page);
        await session.send("Network.enable");
        await session.send("Network.emulateNetworkConditions", {
          offline: false, latency: 110, downloadThroughput: 1500000, uploadThroughput: 600000, connectionType: "cellular4g",
        });
        await page.addInitScript(() => {
          performance.setResourceTimingBufferSize(2000);
          localStorage.setItem("hj.access-token", "e2e-local-marker");
        });
        if (direct) {
          stage = "直达资金明细";
          const result = await directCashflows(page, activate, width);
          console.log(JSON.stringify({ width, round, stage, ...result }));
          if (!result.matches || result.reads !== 1 || result.presets !== 1 || result.overflow > 0 ||
            result.protocol !== (https ? "h2" : "http/1.1")) process.exitCode = 1;
          continue;
        }
        await page.goto(origin + "/#/funds?tab=overview", { waitUntil: "domcontentloaded" });
        for (const label of labels) {
          stage = label;
          const entry = page.locator('section[aria-label="资金构成"]').getByRole("button", { name: width > 640 ? `查看${label}明细` : new RegExp(label) }).first();
          await entry.scrollIntoViewIfNeeded();
          if (afterIdle && label === labels[0]) await page.waitForTimeout(1400);
          await entry.evaluate((el, label) => {
            el.addEventListener("click", () => {
              const start = performance.now();
              const top = el.getBoundingClientRect().top;
              const visible = node => node?.getClientRects().length && node.getBoundingClientRect().top < innerHeight;
              const times = window.fundTimes = { start, entry: Math.round(start) };
              function frame() {
                const modal = document.querySelector('[role=dialog]');
                if (times.backStart != null) {
                  if (!modal && visible(el) && Math.abs(el.getBoundingClientRect().top - top) <= 2) {
                    times.back = Math.round(performance.now() - times.backStart);
                    return;
                  }
                } else if (visible(modal) && modal.innerText.includes(label + "明细") && visible(modal.querySelector("button.ant-modal-close"))) {
                  const elapsed = Math.round(performance.now() - start);
                  times.dialog ??= elapsed;
                  const row = modal.querySelector("tr[data-row-key], [role=listitem], .funds-order-link, .ant-modal-body .funds-detail-link");
                  const empty = modal.innerText.includes(label === "可用余额" ? "暂无可见资金账户" : "当前没有占用订单");
                  if (!modal.querySelector('[role=alert], .ant-spin-spinning, [aria-busy=true]') && (empty || visible(row) && row.innerText.trim())) {
                    times.ready ??= elapsed;
                    times.overflow = Math.max(0, modal.getBoundingClientRect().right - innerWidth);
                    times.font = getComputedStyle(modal.querySelector(".ant-modal-title") ?? modal).fontSize;
                    times.empty = empty;
                  }
                }
                requestAnimationFrame(frame);
              }
              requestAnimationFrame(frame);
            }, { capture: true, once: true });
          }, label);
          await activate(entry);
          stage += "内容";
          await page.waitForFunction(() => window.fundTimes?.ready != null);
          if (account) {
            stage = "账户流水";
            const times = await measureAccount(page, activate, width);
            console.log(JSON.stringify({ width, round, label: stage, ...times }));
            if (times.early || times.reads !== 1 || !times.correct || !times.matches || times.overflow > 0) process.exitCode = 1;
            continue;
          }
          const back = page.getByRole("dialog").getByText("返回总览", { exact: true });
          await back.evaluate(el => el.addEventListener("click", () => { window.fundTimes.backStart = performance.now(); }, { once: true, capture: true }));
          stage += "返回";
          await activate(back);
          await page.waitForFunction(() => window.fundTimes.back != null);
          const metrics = await page.evaluate(() => {
            const { start, backStart, ...times } = window.fundTimes;
            const reads = performance.getEntriesByType("resource").filter(r => r.startTime >= start && r.name.includes("/occupied-orders"));
            const first = reads[0];
            const queue = first && Math.round(first.requestStart - first.startTime);
            const scripts = first && performance.getEntriesByType("resource").filter(r =>
              r.name.endsWith(".js") && r.startTime < first.requestStart && r.responseEnd > first.startTime).length;
            return { ...times, queue, scripts, reads: reads.length, requestStart: reads.length ? Math.round(reads[0].startTime - start) : null };
          });
          console.log(JSON.stringify({ width, round, label, afterIdle, ...metrics }));
          if (metrics.reads !== Number(label !== "可用余额")) process.exitCode = 1;
        }
      } catch (error) {
        console.log(JSON.stringify({ width, round, stage, error: error.name, metrics: await page.evaluate(() => window.accountTimes ?? window.fundTimes) }));
        process.exitCode = 1;
      } finally {
        await page.context().close();
      }
    }
  }
} finally {
  await browser.close();
}

async function measureAccount(page, activate, width) {
  const link = page.locator("[role=dialog] tr[data-row-key] .funds-detail-link:visible").first();
  await link.evaluate(button => {
    const key = button.closest("tr").dataset.rowKey;
    const visible = el => el?.getClientRects().length && el.getBoundingClientRect().top < innerHeight;
    button.addEventListener("click", () => {
      const start = performance.now();
      const top = button.getBoundingClientRect().top;
      const early = performance.getEntriesByType("resource").some(r => new URL(r.name).pathname === "/api/cashflows");
      const times = window.accountTimes = { start, early, balanceReady: window.fundTimes.ready };
      function check() {
        const context = document.querySelector(".finance-detail-context");
        const panel = document.querySelector(".finance-cashflow");
        if (times.returnStart != null) {
          const row = document.querySelector('[role=dialog] tr[data-row-key="' + CSS.escape(key) + '"] .funds-detail-link');
          if (!context && visible(row) && Math.abs(row.getBoundingClientRect().top - top) <= 2) {
            times.back = Math.round(performance.now() - times.returnStart);
            return;
          }
          if (!context && visible(document.querySelector('section[aria-label="资金构成"]'))) {
            times.overview ??= Math.round(performance.now() - times.returnStart);
          }
        } else if (visible(context) && new URLSearchParams(location.hash.split("?")[1]).get("pool_id") === key) {
          times.context ??= Math.round(performance.now() - start);
          const row = panel?.querySelector("tr[data-row-key]");
          if (visible(row) && row.innerText.trim() && !panel.querySelector('[aria-busy=true], .ant-spin-spinning, [role=alert]')) {
            times.ready ??= Math.round(performance.now() - start);
            const reads = performance.getEntriesByType("resource").filter(r =>
              r.startTime >= start && new URL(r.name).pathname === "/api/cashflows");
            times.reads = reads.length;
            times.correct = reads.every(r => new URL(r.name).searchParams.get("pool_id") === key);
            times.overflow = document.documentElement.scrollWidth - innerWidth;
            if (reads.length) {
              times.api = Math.round(reads[0].responseEnd - start);
              times.queue = Math.round(reads[0].requestStart - reads[0].startTime);
            }
          }
        }
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    }, { once: true, capture: true });
  });
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === "/api/cashflows"),
    activate(link),
  ]);
  await page.waitForFunction(() => window.accountTimes?.ready != null);
  const first = (await response.json()).items[0];
  const matches = first != null && await page.locator(".finance-cashflow tr[data-row-key]").first()
    .evaluate((row, id) => row.dataset.rowKey === String(id), first.id);
  const back = page.locator(".finance-detail-context").getByText("返回总览");
  await back.evaluate(el => el.addEventListener("click", () => { window.accountTimes.returnStart = performance.now(); }, { once: true, capture: true }));
  await activate(back);
  await page.waitForFunction(narrow => window.accountTimes.back != null ||
    (narrow && window.accountTimes.overview != null), width <= 640);
  return page.evaluate(matches => {
    const { start, returnStart, ...times } = window.accountTimes;
    return { ...times, matches };
  }, matches);
}

async function directCashflows(page, activate, width) {
  await page.addInitScript(() => {
    window.directTimes = {};
    function frame() {
      const panel = document.querySelector(".finance-cashflow");
      const row = panel?.querySelector("tr[data-row-key]");
      const rect = row?.getBoundingClientRect();
      if (rect?.height && rect.top < innerHeight && rect.bottom > 0 && row.innerText.trim() &&
        !panel.querySelector('[role=alert], [aria-busy=true], .ant-spin-spinning')) {
        requestAnimationFrame(() => {
          if (!row.isConnected || !row.getClientRects().length) return frame();
          window.directTimes.ready = Math.round(performance.now());
          window.directTimes.overflow = document.documentElement.scrollWidth - innerWidth;
        });
      } else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === "/api/cashflows"),
    page.goto(origin + "/#/funds?tab=cashflows", { waitUntil: "domcontentloaded" }),
  ]);
  const first = (await response.json()).items[0];
  if (!first) throw new Error("当前期间没有资金流水");
  await page.waitForFunction(() => window.directTimes.ready != null);
  const panel = page.locator(".finance-cashflow");
  const matches = await panel.locator("tr[data-row-key]").first().evaluate((row, id) => row.dataset.rowKey === String(id), first.id);
  if (width <= 640) await activate(panel.getByRole("button", { name: /^筛选/ }).first());
  await panel.locator(".ant-picker-range:visible").first().waitFor();
  const presets = await panel.getByRole("button", { name: "本期", exact: true }).count();
  const metrics = await page.evaluate(() => {
    const reads = performance.getEntriesByType("resource").filter(r => new URL(r.name).pathname === "/api/cashflows");
    const first = reads[0];
    return { ...window.directTimes, reads: reads.length, protocol: first?.nextHopProtocol,
      start: Math.round(first?.startTime), queue: Math.round(first?.requestStart - first?.startTime),
      api: Math.round(first?.responseEnd), filter: Math.round(performance.now()) };
  });
  return { ...metrics, matches, presets };
}
