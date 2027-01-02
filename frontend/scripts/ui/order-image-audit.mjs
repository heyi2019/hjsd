import { chromium } from "playwright";

// 由本地测试环境提供一个带图订单。仅输出计数、尺寸与耗时。
const number = process.env.HJ_AUDIT_ORDER;
if (!number || !/^(HS|TH|DG)\d+$/.test(number)) throw new Error("请提供本机带图测试订单");
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 640, 1366]) {
    const touch = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
    const activate = locator => touch ? locator.tap() : locator.click();
    page.setDefaultTimeout(6000);
    const result = { width, stage: "台账", originals: 0, thumbnails: 0, beforePreview: 0 };
    try {
      await page.addInitScript(() => {
        performance.setResourceTimingBufferSize(2000);
        localStorage.setItem("hj.access-token", "e2e-local-marker");
      });
      page.on("request", request => {
        const url = new URL(request.url());
        if (!url.pathname.includes("/execution-images/")) return;
        if (url.searchParams.get("thumbnail") === "true") result.thumbnails++;
        else result.originals++;
      });
      await page.goto("http://127.0.0.1:54386/#/business/ledger?search=" + encodeURIComponent(number));
      const row = page.locator(width <= 640 ? ".orders-h5-row" : ".orders-ledger tr.ant-table-row").filter({ hasText: number }).first();
      const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/execution-detail"));
      const [detail] = await Promise.all([response, activate(row.locator(width <= 640 ? ".h5-card-trigger:enabled" : "td:not(.ant-table-cell-fix-right)").first())]);
      const data = await detail.json();
      const refs = ["secondary_images", "wallet_realname_images", "account_images"].flatMap(field => data.account[field] ?? []);
      result.deferred = refs.length > 0 && refs.every(src => /^deferred-(image|video):/.test(src));
      result.stage = "缩略图";
      const card = page.locator(".order-detail__image-card, .account-proof-tile").filter({
        has: page.locator('button[aria-label^="预览"]'),
      }).first();
      await card.scrollIntoViewIfNeeded();
      const thumb = card.locator("img").first();
      await thumb.waitFor();
      result.size = await thumb.evaluate(async img => {
        await img.decode();
        return Math.max(img.naturalWidth, img.naturalHeight);
      });
      result.stage = "原图";
      const button = card.locator("button.order-detail__image-action").first();
      await button.evaluate(el => el.addEventListener("click", () => { window.previewStart = performance.now(); }, { capture: true, once: true }));
      await activate(button);
      const original = page.locator(".evidence-preview .ant-image-preview-img:visible").first();
      await original.waitFor();
      result.originalMs = await original.evaluate(async img => {
        await img.decode();
        return Math.round(performance.now() - window.previewStart);
      });
      result.beforePreview = await page.evaluate(() => {
        const originals = performance.getEntriesByType("resource").filter(entry => {
          const url = new URL(entry.name);
          return url.pathname.includes("/execution-images/") && url.searchParams.get("thumbnail") !== "true";
        });
        if (!Number.isFinite(window.previewStart) || originals.length !== 1) throw new Error("原图计时缺失");
        return originals.filter(entry => entry.startTime < window.previewStart).length;
      });
      if (!result.deferred || !result.thumbnails || result.size > 320 || result.beforePreview || result.originals !== 1) throw new Error("图片读取异常");
      result.stage = "完成";
    } catch (error) {
      result.error = error.name;
      process.exitCode = 1;
    } finally {
      console.log(JSON.stringify(result));
      await page.context().close();
    }
  }
} finally {
  await browser.close();
}
