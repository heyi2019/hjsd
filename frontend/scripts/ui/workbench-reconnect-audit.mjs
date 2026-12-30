import { chromium } from "playwright";

// 仅在本机预览中中断一次首屏汇总，等到页面结束失败读取后再恢复网络。
const rounds = Number(process.argv[2] ?? 1);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error("需要正整数轮次");
const https = process.argv.includes("--https");
const origin = https ? "https://127.0.0.1:54388" : "http://127.0.0.1:54386";
const isSummary = url => url.origin === origin && url.pathname === "/api/workbench/summary";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (let round = 1; round <= rounds; round++) {
    for (const width of [390, 640, 1366]) {
      const page = await browser.newPage({
        ignoreHTTPSErrors: https, serviceWorkers: "block",
        viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390,
      });
      const result = { round, width, stage: "启动", failedReads: 0, successfulReads: 0 };
      page.setDefaultTimeout(10000);
      try {
        await page.addInitScript(() => localStorage.setItem("hj.access-token", "e2e-local-marker"));
        page.on("requestfailed", request => {
          if (isSummary(new URL(request.url()))) result.failedReads++;
        });
        page.on("response", response => {
          if (response.ok() && isSummary(new URL(response.url()))) result.successfulReads++;
        });
        const first = Promise.withResolvers();
        await page.route(isSummary, route => first.resolve(route), { times: 1 });
        await page.goto(origin + "/#/workbench", { waitUntil: "commit" });
        const section = 'section[aria-label="我的业务总览"]';
        await page.locator(section + "[aria-busy=true]").waitFor();
        const held = await Promise.race([
          first.promise,
          page.waitForTimeout(10000).then(() => { throw new Error("未收到汇总请求"); }),
        ]);
        result.stage = "断网";
        await page.context().setOffline(true);
        await held.abort("internetdisconnected");
        await page.getByText("连接中断，正在自动重连…").waitFor();
        await page.locator(section + "[aria-busy=false]").waitFor();
        if (!result.failedReads || result.successfulReads) throw new Error("未复现首次读取失败");
        result.stage = "恢复";
        const start = await page.evaluate(() => performance.now());
        const [response] = await Promise.all([
          page.waitForResponse(r => r.ok() && isSummary(new URL(r.url()))),
          page.context().setOffline(false),
        ]);
        const expected = (await response.json()).personal_orders;
        if (!Number.isSafeInteger(expected)) throw new Error("缺少可核对的统计");
        result.stage = "核对";
        const visible = await page.waitForFunction(({ section, expected }) => {
          const card = document.querySelector(section + '[aria-busy=false] [data-testid="workbench-personal-orders"]');
          if (!card?.getClientRects().length || !card.innerText.replaceAll(",", "").match(/\d+/g)?.includes(String(expected))) return;
          return new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
        }, { section, expected });
        result.recoveryMs = Math.round(await visible.jsonValue() - start);
        await page.getByText("连接中断，正在自动重连…").waitFor({ state: "hidden" });
        if (result.failedReads > 3 || result.successfulReads !== 1) {
          result.stage = "检查重复读取";
          throw new Error("汇总读取次数异常");
        }
        result.stage = "通过";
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
