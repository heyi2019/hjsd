import { deviceOf, evaluate } from "../testing/performance/metrics.mjs";
import { chromium } from "playwright";

// 每次创建独立上下文，只放入本地 E2E 身份，不输出汇总值、查询参数和令牌。
const rounds = Number(process.argv[2] ?? 1);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error("需要正整数轮次");
const throttled = process.argv.includes("--4g");
const saveData = process.argv.includes("--save-data");
const apiDelayMs = process.argv.includes("--api-delay") ? 250 : 0;
const observe = saveData || process.argv.includes("--observe");
const cpuRate = process.argv.includes("--cpu4") ? 4 : 1;
// 仅支持本机预览。HTTPS 端口需由本机测试代理提供，协议按浏览器实际协商结果记录。
const https = process.argv.includes("--https");
const origin = https ? "https://127.0.0.1:54388" : "http://127.0.0.1:54386";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (let round = 1; round <= rounds; round++) {
    for (const width of round % 2 ? [1366, 390, 640] : [640, 390, 1366]) {
      const page = await browser.newPage({
        ignoreHTTPSErrors: https,
        viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390, serviceWorkers: "block",
      });
      const sample = { round, width, throttled, cpuRate, saveData, apiDelayMs };
      let pageErrors = 0;
      page.on("pageerror", () => { pageErrors++; });
      try {
        if (saveData) {
          await page.addInitScript(() => {
            Object.defineProperty(navigator.connection, "saveData", { get: () => true });
          });
        }
        if (apiDelayMs) {
          await page.route(origin + "/api/**", async route => {
            await new Promise(resolve => setTimeout(resolve, apiDelayMs));
            await route.continue();
          });
        }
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
          // 只记录时间区间，不保存任务来源、页面内容或凭据。
          window.startupTasks = [];
          if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
            new PerformanceObserver(list => {
              for (const task of list.getEntries()) window.startupTasks.push([task.startTime, task.startTime + task.duration]);
            }).observe({ type: "longtask", buffered: true });
          }
          localStorage.setItem("hj.access-token", "e2e-local-marker");
        });
        const live = page.waitForResponse(response => new URL(response.url()).pathname === "/api/workbench/summary" &&
          response.ok(), { timeout: 30000 }).then(response => response.json()).then(data => data.personal_orders);
        const [expected] = await Promise.all([live, page.goto(origin + "/#/workbench", { waitUntil: "commit" })]);
        if (!Number.isSafeInteger(expected)) throw new TypeError("工作台订单数不可用");
        const measured = await page.waitForFunction(count => {
          const card = document.querySelector('section[aria-label="我的业务总览"][aria-busy=false] [data-testid="workbench-personal-orders"]');
          if (!card?.getClientRects().length || !card.innerText.replaceAll(",", "").match(/\d+/g)?.includes(String(count))) return;
          return new Promise(resolve => requestAnimationFrame(() => {
            const reads = performance.getEntriesByType("resource");
            const profiles = reads.filter(entry => new URL(entry.name).pathname === "/api/auth/me");
            const summary = reads.filter(entry => new URL(entry.name).pathname === "/api/workbench/summary");
            const last = summary.at(-1);
            const ready = Math.round(performance.now());
            // 只统计可见帧前已经完成的资源，不能将最后完成的下载直接视为阻塞原因。
            const assets = (suffix, label) => {
              const entries = reads.filter(entry => new URL(entry.name).pathname.endsWith(suffix));
              return {
                [label + "Count"]: entries.length,
                [label + "Bytes"]: entries.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
                [label + "End"]: entries.length ? Math.round(Math.max(...entries.map(entry => entry.responseEnd))) : null,
              };
            };
            const timing = name => last.serverTiming.find(item => item.name === name)?.duration ?? null;
            const profileEnd = profiles.at(-1)?.responseEnd;
            const overlap = profileEnd === undefined ? null : window.startupTasks.reduce((sum, [start, end]) =>
              sum + Math.max(0, Math.min(end, last.startTime) - Math.max(start, profileEnd)), 0);
            resolve({
              profileToSummaryMs: profileEnd === undefined ? null : Math.round(last.startTime - profileEnd),
              handoffLongTaskMs: overlap === null || !PerformanceObserver.supportedEntryTypes.includes("longtask")
                ? null : Math.round(overlap),
              protocol: last.nextHopProtocol,
              ready, requests: summary.length,
              profileRequests: profiles.length,
              profileStart: profiles.length ? Math.round(profiles[0].startTime) : null,
              profileEnd: profiles.length ? Math.round(profiles.at(-1).responseEnd) : null,
              summaryStart: Math.round(last.startTime), summaryEnd: Math.round(last.responseEnd),
              queueMs: Math.round(last.requestStart - last.startTime),
              firstByteMs: Math.round(last.responseStart - last.requestStart),
              downloadMs: Math.round(last.responseEnd - last.responseStart),
              upstreamMs: timing("upstream"), apiMs: timing("api"),
              ...Object.fromEntries(last.serverTiming.filter(item =>
                /^(aggregate|orders|inventory|contracts|earnings)(Sql|Cpu|Gc)?$/.test(item.name)
              ).map(item => [item.name + "Ms", item.duration])),
              afterResponseMs: ready - Math.round(last.responseEnd),
              ...assets(".js", "script"), ...assets(".css", "style"),
              overflow: document.documentElement.scrollWidth - innerWidth,
            });
          }));
        }, expected, { timeout: 30000 });
        Object.assign(sample, await measured.jsonValue());
        if (observe) {
          await page.waitForTimeout(4000);
          sample.observation = await page.evaluate(() => {
            const entries = performance.getEntriesByType("resource");
            const scripts = entries.filter(entry => new URL(entry.name).pathname.endsWith(".js"));
            return {
              saveData: navigator.connection.saveData,
              apiCount: entries.filter(entry => new URL(entry.name).pathname.startsWith("/api/")).length,
              scriptCount: scripts.length,
              scriptBytes: scripts.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
            };
          });
          if (sample.observation.saveData !== saveData) throw new Error("省流模拟状态不符");
        }
        if (sample.profileRequests !== 1 || sample.requests !== 1 || sample.overflow > 0) {
          sample.error = "请求次数异常或页面横向溢出";
          process.exitCode = 1;
        }
      } catch (error) {
        sample.error = error.name;
        process.exitCode = 1;
      } finally {
        if (pageErrors) {
          sample.pageErrors = pageErrors;
          sample.error ??= "页面运行错误";
          process.exitCode = 1;
        }
        if (!sample.error) sample.grade = evaluate("startup", deviceOf(width), sample.ready);
        console.log(JSON.stringify(sample));
        await page.context().close();
      }
    }
  }
} finally {
  await browser.close();
}
