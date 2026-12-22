import { uiResponse } from "./ui-data";
export { uiContacts, uiOrders, uiExample } from "./ui-data";

import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";

// ERP_E2E_CAPTURE_UI=1 时按用例保存接口样本，供本地制作 UI mock。
export async function captureUiResponses({ page }: { page: Page }, testInfo: TestInfo) {
  if (testInfo.config.metadata.offlineUI || process.env.ERP_E2E_CAPTURE_UI !== "1" || process.env.HEIJIN_EPHEMERAL_E2E !== "1") return;
  let index = 0;
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.method() !== "GET" || request.resourceType() === "document") return route.fallback();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/auth/")) return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.ok() && response.headers()["content-type"]?.includes("application/json")) {
      const name = encodeURIComponent(url.pathname.slice(5)).slice(0, 150);
      await writeFile(testInfo.outputPath(`${++index}-${name}.json`), await response.body(), { mode: 0o600 });
    }
    await route.fulfill({ response });
  });
}

// 页面专用路由优先，所有新窗口也受 context 的默认拦截保护。
export async function installUiMock({ context }: { context: BrowserContext }, info: TestInfo) {
  if (!info.tags.includes("@mock-ui")) return;
  await context.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(5);
    if (request.method() === "POST" && path === "notifications/sync-reminders") {
      return route.fulfill({ json: { created: 0, resolved: 0 } });
    }
    const json = request.method() === "GET" ? uiResponse(path, url.searchParams) : undefined;
    if (json !== undefined) return route.fulfill({ json });
    console.warn("缺少界面样例", request.method(), path);
    return route.fulfill({ status: 501, json: { message: "未定义界面样例" } });
  });
}
