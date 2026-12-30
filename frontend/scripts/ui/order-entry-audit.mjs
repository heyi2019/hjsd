import { chromium } from "playwright";

// 仅在本机只读预览使用。跨入口核对同一笔在库单，不输出业务字段。
const origin = "https://127.0.0.1:54388/#/business/";
const browser = await chromium.launch({ channel: "chrome" });
let number;
let identity;
const secondPage = process.argv.includes("--second-page");
const throttled = process.argv.includes("--4g");
try {
  for (const width of [390, 640, 1366]) {
    const touch = width === 390;
    const compact = width <= 640;
    for (const source of ["inventory", "ledger"]) {
      const inventory = source === "inventory";
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: touch, hasTouch: touch,
        ignoreHTTPSErrors: true, serviceWorkers: "block" });
      page.setDefaultTimeout(6500);
      const activate = target => touch ? target.tap() : target.click();
      const result = { width, source, throttled, secondPage, stage: "列表", reads: 0, originals: 0 };
      try {
        await page.addInitScript(() => {
          performance.setResourceTimingBufferSize(2000);
          localStorage.setItem("hj.access-token", "e2e-local-marker");
        });
        if (throttled) {
          const session = await page.context().newCDPSession(page);
          await session.send("Network.enable");
          await session.send("Network.emulateNetworkConditions", { offline: false, latency: 110,
            downloadThroughput: 1500000, uploadThroughput: 600000, connectionType: "cellular4g" });
        }
        const list = compact ? (inventory ? ".inventory-h5-row" : ".orders-h5-row")
          : (inventory ? ".inventory-table" : ".orders-ledger") + " tr.ant-table-row";
        const pageTwo = page.locator(".ant-pagination-item-2:visible").first();
        if (secondPage) {
          result.stage = "翻页";
          await page.goto(origin + source);
          const first = await page.locator(list + ":visible").first().innerText();
          const previous = first.match(/(?:HS|TH|DG)\d+/)?.[0];
          if (!previous) throw new Error();
          const next = page.locator(".ant-pagination-next:visible button:enabled").first();
          await next.evaluate((el, { list, previous }) => {
            el.addEventListener("click", () => {
              const start = performance.now();
              let candidate;
              const poll = () => {
                const first = document.querySelector(list);
                const no = first?.innerText.match(/(?:HS|TH|DG)\d+/)?.[0];
                const elapsed = performance.now() - start;
                const rect = first?.getBoundingClientRect();
                const headerBottom = document.querySelector("header.topbar")?.getBoundingClientRect().bottom ?? 0;
                if (no && no !== previous && rect.height > 0 && rect.top >= Math.max(0, headerBottom) && rect.top < innerHeight &&
                  first.contains(document.elementFromPoint((Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2, rect.top + rect.height / 2)) && !first.closest('[aria-busy=true],.ant-spin-blur')) {
                  if (candidate === no) {
                    window.secondRow = { no, ms: Math.round(elapsed), top: Math.round(rect.top) };
                    return;
                  }
                  candidate = no;
                } else candidate = undefined;
                if (elapsed < 6000) requestAnimationFrame(poll);
              };
              requestAnimationFrame(poll);
            }, { capture: true, once: true });
          }, { list, previous });
          const [response] = await Promise.all([page.waitForResponse(r => {
            const url = new URL(r.url());
            return url.pathname.endsWith(inventory ? "/stocks/inventory/ledger" : "/api/orders")
              && Number(url.searchParams.get("offset")) > 0 && url.searchParams.get("offset") === url.searchParams.get("limit");
          }), activate(next)]);
          const { items } = await response.json();
          const orders = inventory ? items.map(item => item.order) : items;
          await page.waitForFunction(() => window.secondRow);
          const current = await page.evaluate(() => window.secondRow);
          if (current.no !== orders[0].order_no) throw new Error();
          result.pageMs = current.ms;
          result.firstTop = current.top;
          result.stage = "末行核对";
          const last = orders.at(-1);
          const accountId = inventory ? items.at(-1).account.id : last.account_id;
          if (!Number.isInteger(last.id) || !Number.isInteger(accountId)
            || (last.account_id != null && last.account_id !== accountId)) throw new Error();
          number = last.order_no;
          identity = [last.id, accountId].join("/");
        } else if (!number) {
          await page.goto(origin + "inventory");
          const text = await page.locator(list + ":visible").first().innerText();
          number = text.match(/(?:HS|TH|DG)\d+/)?.[0];
          if (!number) throw new Error();
          await page.goto("about:blank");
        }
        if (!secondPage) await page.goto(origin + source + "?search=" + encodeURIComponent(number));
        const rows = page.locator(list + ":visible");
        // 展开行内会新增嵌套表格，返回时仍需操作原来的主表行。
        const row = secondPage ? rows.nth((await rows.count()) - 1) : rows.filter({ hasText: number }).first();
        if (secondPage && (await row.innerText()).match(/(?:HS|TH|DG)\d+/)?.[0] !== number) throw new Error();
        const trigger = row.locator(compact ? ".h5-card-trigger:enabled" : "td:not(.ant-table-cell-fix-right)").first();
        await trigger.waitFor();
        await trigger.scrollIntoViewIfNeeded();
        const top = await row.evaluate(el => el.getBoundingClientRect().top);
        const url = page.url();
        const detail = compact ? (inventory ? ".inventory-h5-detail" : ".orders-ledger-h5-detail")
          : (inventory ? ".inventory-table" : ".orders-ledger") + " tr.ant-table-expanded-row";
        const responses = [];
        page.on("request", request => {
          const address = new URL(request.url());
          if (address.pathname.endsWith("/execution-detail")) result.reads++;
          if (address.pathname.includes("/execution-images/") && address.searchParams.get("thumbnail") !== "true") result.originals++;
        });
        page.on("response", response => {
          if (new URL(response.url()).pathname.endsWith("/execution-detail")) responses.push(response);
        });
        result.stage = "详情";
        await trigger.evaluate((el, { detail, number }) => {
          el.addEventListener("click", () => {
            const start = performance.now();
            window.entryStart = start;
            const times = window.entryTimes = {};
            const poll = () => {
              const section = document.querySelector(detail);
              const ms = Math.round(performance.now() - start);
              if (section?.getClientRects().length) {
                times.open ??= ms;
                const summary = section.querySelector(".h5-account-summary, .desktop-order-detail__summary");
                const status = summary?.querySelector(".ledger-status, .ui-status-tag");
                if (summary?.innerText.match(/(?:HS|TH|DG)\d+/)?.[0] === number &&
                  ((status?.getClientRects().length && status.innerText.trim()) || /¥[+-]?\d/.test(summary.innerText))) times.summary ??= ms;
                if (section.querySelector('.h5-order-sections[aria-busy=false], .order-detail__section--party')?.getClientRects().length) {
                  times.sections = ms;
                  return;
                }
              }
              if (ms < 6000) requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          }, { once: true, capture: true });
        }, { detail, number });
        await activate(trigger);
        await page.waitForFunction(() => window.entryTimes?.sections != null);
        Object.assign(result, await page.evaluate(() => window.entryTimes));
        Object.assign(result, await page.evaluate(() => {
          const entries = performance.getEntriesByType("resource").filter(r => r.startTime >= window.entryStart);
          const request = entries.find(r => new URL(r.name).pathname.endsWith("/execution-detail"));
          return {
            requestMs: request && Math.round(request.startTime - window.entryStart),
            responseMs: request && Math.round(request.responseEnd - window.entryStart),
            moduleEndMs: Math.max(0, ...entries.filter(r => /\.(js|css)$/.test(new URL(r.name).pathname))
              .map(r => Math.round(r.responseEnd - window.entryStart))),
          };
        }));
        result.stage = "订单核对";
        if (responses.length !== 1 || result.summary == null) throw new Error();
        const data = await responses[0].json();
        const order = data.orders.find(item => item.order_no === number);
        const key = [order?.order_id, data.account.id].join("/");
        if (!order || !new URL(responses[0].url()).pathname.endsWith("/orders/" + order.order_id + "/execution-detail")
          || !data.image_previews || new URL(responses[0].url()).searchParams.get("defer_images") !== "true" || (identity && identity !== key)) throw new Error();
        identity = key;
        result.stage = "返回";
        const close = compact ? page.locator(detail + " .h5-drilldown-page__back") : trigger;
        await close.evaluate((el, { list, number, detail, top }) => {
          el.addEventListener("click", () => {
            const start = performance.now();
            const poll = () => {
              const ms = Math.round(performance.now() - start);
              const item = [...document.querySelectorAll(list)].find(node => node.getClientRects().length && node.innerText.match(/(?:HS|TH|DG)\d+/)?.[0] === number);
              if (item && !document.querySelector(detail)?.getClientRects().length && Math.abs(item.getBoundingClientRect().top - top) <= 2) {
                window.restoredMs = ms;
              } else if (ms < 5500) requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          }, { capture: true, once: true });
        }, { list, number, detail, top });
        await activate(close);
        await page.locator(detail + ":visible").first().waitFor({ state: "hidden" });
        await row.waitFor();
        await page.waitForFunction(() => window.restoredMs != null);
        result.returnMs = await page.evaluate(() => window.restoredMs);
        result.offset = await row.evaluate((el, y) => Math.round(Math.abs(el.getBoundingClientRect().top - y)), top);
        if (secondPage && !await pageTwo.evaluate(el => el.classList.contains("ant-pagination-item-active"))) throw new Error();
        if (page.url() !== url || result.offset > 2 || result.reads !== 1 || result.originals) throw new Error();
        result.stage = "完成";
      } catch (error) {
        result.error = error.name;
        process.exitCode = 1;
      } finally {
        console.log(JSON.stringify(result));
        await page.context().close();
      }
    }
  }
} finally {
  await browser.close();
}
