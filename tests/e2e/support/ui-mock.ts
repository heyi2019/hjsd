import { uiResponse } from "./ui-data";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";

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
