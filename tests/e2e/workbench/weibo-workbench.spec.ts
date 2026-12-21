import { expect, test as base } from "@playwright/test";
import { createServer } from "node:net";
import { api } from "../support/modal-workflows";

const stateUrl = "/workbench/weibo/state";

// ERP 页面只能访问本轮本机测试服务；平台请求和后台浏览器命令均禁止。
const test = base.extend<{}, { blockedProxy: number }>({
  blockedProxy: [async ({}, use) => {
    const server = createServer(socket => socket.destroy());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("离线代理未启动");
    try { await use(address.port); }
    finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  }, { scope: "worker" }],
  launchOptions: [async ({ blockedProxy }, use) => {
    await use({ args: ["--disable-quic", `--proxy-server=http://127.0.0.1:${blockedProxy}`,
      "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1"] });
  }, { scope: "worker" }],
});
test.use({ channel: "chromium" });
test.beforeEach(async ({ context }) => {
  const allowed = new Set([new URL(api).origin, `http://127.0.0.1:${process.env.ERP_E2E_FRONTEND_PORT}`]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!allowed.has(url.origin)) return route.abort();
    if (route.request().method() === "POST" && url.pathname.startsWith("/api/workbench/weibo/commands")) return route.abort();
    return route.continue();
  });
});

test("无微博权限的账号不能打开工作台或读取状态", async ({ page, request }) => {
  const denied = await request.get(api + stateUrl, { headers: { "X-Dev-User": "viewer" } });
  expect(denied.status()).toBe(403);
  await page.addInitScript(() => localStorage.setItem("hj.dev-user", "viewer"));
  await page.goto("/#/workbench/weibo");
  await expect(page).toHaveURL(/#\/workbench\/?$/);
  await expect(page.getByRole("region", { name: "微博铺货" })).toHaveCount(0);
});


test("ERP 确认发布前可取消，重复确认只产生一次模拟请求", async ({ page }) => {
  const revision = crypto.randomUUID();
  const jobs = ["ready", "paused", "sent", "unknown"].map((status, i) => ({
    id: crypto.randomUUID(), goods: String(810000 + i), code: "YYW80" + i, status,
    batch: crypto.randomUUID(), price: "110.00", payload: { count: 1 },
  }));
  await page.route("**/api/workbench/weibo/state", route => route.fulfill({ json: {
    revision, jobs, archives: [], captures: [], assets: [],
    settings: { interval: "91", daily: "5", topics: "", nextCode: "YYW804" },
  } }));
  const attempts: unknown[] = [];
  const command = { id: 811, action: "publish", status: "SUCCEEDED", result: {} };
  await page.route("**/api/workbench/weibo/commands*", route => {
    if (route.request().method() === "POST") {
      attempts.push(route.request().postDataJSON());
      return route.fulfill({ json: command });
    }
    return route.fulfill({ json: { items: attempts.length ? [command] : [] } });
  });
  await page.goto("/#/workbench/weibo");
  await page.getByRole("tab", { name: "发布队列" }).click();
  const open = page.getByRole("button", { name: "确认发布" });
  const dialog = page.getByRole("dialog", { name: "确认公开发布微博？" });
  await open.click();
  await expect(dialog).toContainText("待发布及暂停共 2 条，间隔至少 91 秒，每日上限 5 条");
  await dialog.getByRole("button", { name: "取消" }).press("Escape");
  await expect(dialog).toBeHidden();
  await open.click();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  expect(attempts).toEqual([]);
  await open.click();
  await dialog.getByRole("button", { name: "公开发布" }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(dialog).toBeHidden();
  expect(attempts).toEqual([{ action: "publish", payload: {
    preview: false, confirmed: true, revision, interval: "91", daily: "5",
  } }]);
});
