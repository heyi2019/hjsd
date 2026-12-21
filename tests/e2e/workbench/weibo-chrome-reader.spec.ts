import { chromium, expect, test } from "@playwright/test";
import path from "node:path";
import { denyProxy } from "./weibo-offline";

test("本机只读采集扩展拒绝错误来源及过期截图请求", async () => {
  const folder = path.resolve(__dirname, "../../../desktop/workbench/weibo_publisher/chrome");
  const proxy = await denyProxy();
  let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    browser = await chromium.launchPersistentContext("", {
      channel: "chromium", headless: true,
      args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`,
        `--proxy-server=http://127.0.0.1:${proxy.port}`, "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1"],
    });
    await browser.route(/^https?:/, route => route.fulfill({ contentType: "text/html", body: "<title>离线测试</title>" }));
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    const extension = new URL(worker.url()).host;
    const page = await browser.newPage();
    const read = async (url: string) => {
      await page.goto(url);
      return page.evaluate(async id => {
        const runtime = (window as any).chrome?.runtime;
        if (!runtime?.sendMessage) return null;
        try { return (await runtime.sendMessage(id, { action: "wangzhe-photos", batch: "expired", goods: "710001" })) ?? null; }
        catch { return null; }
      }, extension);
    };
    expect(await read("http://127.0.0.1:5188/#/workbench/weibo")).toEqual({ error: "expired" });
    expect(await read("http://127.0.0.1:5189/")).toBeNull();
    expect(await read("https://example.com/")).toBeNull();
  } finally {
    await browser?.close();
    await new Promise<void>((resolve, reject) => proxy.server.close(error => error ? reject(error) : resolve()));
  }
});
