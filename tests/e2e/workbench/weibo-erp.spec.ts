import { chromium, expect, test as base, type BrowserContext } from "@playwright/test";
import { admin, api } from "../support/modal-workflows";

import { denyProxy } from "./weibo-offline";

const stateUrl = "/workbench/weibo/state";
const test = base.extend<{ isolated: BrowserContext }>({
  isolated: async ({ request }, use) => {
    const proxy = await denyProxy();
    const origin = `http://127.0.0.1:${process.env.ERP_E2E_FRONTEND_PORT}`;
    let context: BrowserContext | undefined;
    try {
      context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, baseURL: origin,
        args: ["--disable-quic", `--proxy-server=http://127.0.0.1:${proxy.port}`,
          "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1"] });
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || (route.request().method() === "POST" && url.pathname.startsWith("/api/workbench/weibo/commands"))) return route.abort();
        return route.continue();
      });
      const teams = await request.get(api + "/teams", { headers: admin });
      expect(teams.ok()).toBeTruthy();
      if (!(await teams.json()).length) {
        const created = await request.post(api + "/teams", { headers: admin, data: { name: "微博测试工作室" } });
        expect(created.ok(), await created.text()).toBeTruthy();
      }
      await use(context);
    } finally {
      await context?.close();
      await new Promise<void>((resolve, reject) => proxy.server.close(error => error ? reject(error) : resolve()));
    }
  },
});

test("ERP 商品共享只上传白名单，新账号仍可读变价，已读不改本机采集与其他账号", async ({ request, isolated }) => {
  // ERP_OFFLINE_E2E
  const roles = await request.get(api + "/roles", { headers: admin });
  expect(roles.ok()).toBeTruthy();
  const operator = (await roles.json()).find((role: { code: string }) => role.code === "OPERATOR");
  const grant = await request.put(api + "/roles/OPERATOR", { headers: admin, data: {
    name: operator.name, permissions: [...new Set([...operator.permissions, "weibo.use"])], expected_revision: operator.revision,
  } });
  expect(grant.ok(), await grant.text()).toBeTruthy();
  const granted = await grant.json();
  try {
    const products = api + "/workbench/weibo/products";
    const actor = { "X-Dev-User": "operator" };
    const invalid = await request.post(products + "/sync", { headers: admin, data: {
      items: [{ goods: "730001", capture: { syncedAt: 1, cost: "100", title: "隐私详情" } }],
    } });
    expect(invalid.status()).toBe(422);
    for (const [syncedAt, cost] of [[1, "100.00"], [2, "90.00"]] as const) {
      const sync = await request.post(products + "/sync", { headers: admin, data: {
        items: [{ goods: "730001", capture: { syncedAt, cost, game: "王者荣耀", shelfStatus: "在售" } }],
      } });
      expect(sync.ok(), await sync.text()).toBeTruthy();
    }
    const beforeAdmin = await request.get(products, { headers: admin });
    const beforeOther = await request.get(products, { headers: actor });
    expect(beforeAdmin.ok(), await beforeAdmin.text()).toBeTruthy();
    expect(beforeOther.ok(), await beforeOther.text()).toBeTruthy();
    const item = (await beforeAdmin.json()).items.find((row: { goods: string }) => row.goods === "730001");
    const otherItem = (await beforeOther.json()).items.find((row: { goods: string }) => row.goods === "730001");
    expect(item.priceAlert.id).toBe(otherItem.priceAlert.id);
    const initialState = await request.get(api + stateUrl, { headers: admin });
    const initialSnapshot = await initialState.json();
    const savedState = await request.put(api + stateUrl, { headers: admin, data: {
      ...initialSnapshot,
      captures: [{ goods: "730001", syncedAt: 1, payload: { cost: "100", title: "仅采集人可见的资料" } }],
      assets: [{ storageKey: "shots:730001", images: ["data:image/jpeg;base64,AAA"] }],
    } });
    expect(savedState.ok(), await savedState.text()).toBeTruthy();
    const stateBefore = await request.get(api + stateUrl, { headers: admin });
    const snapshotBefore = await stateBefore.json();
    expect(snapshotBefore.captures[0].payload.title).toBe("仅采集人可见的资料");
    expect(JSON.stringify(otherItem)).not.toContain("仅采集人可见的资料");
    const page = await isolated.newPage();
    await page.goto("/#/workbench/weibo");
    await page.getByRole("tab", { name: "商品管理" }).click();
    const row = page.getByRole("row").filter({ hasText: "730001" });
    await expect(row).toContainText("90.00");
    await row.getByRole("button", { name: "标为已读" }).click();
    await expect(row.getByRole("button", { name: "标为已读" })).toHaveCount(0);
    const afterAdmin = await request.get(products, { headers: admin });
    const afterOther = await request.get(products, { headers: actor });
    expect((await afterAdmin.json()).items.find((value: { goods: string }) => value.goods === "730001").priceAlert).toBeUndefined();
    expect((await afterOther.json()).items.find((value: { goods: string }) => value.goods === "730001").priceAlert.id).toBe(otherItem.priceAlert.id);
    const otherPage = await isolated.newPage();
    await otherPage.addInitScript(() => localStorage.setItem("hj.dev-user", "operator"));
    await otherPage.goto("/#/workbench/weibo");
    await otherPage.getByRole("tab", { name: "商品管理" }).click();
    const otherRow = otherPage.getByRole("row").filter({ hasText: "730001" });
    await expect(otherRow.getByRole("button", { name: "标为已读" })).toBeVisible();
    await otherRow.getByRole("button", { name: "标为已读" }).click();
    await expect(otherRow.getByRole("button", { name: "标为已读" })).toHaveCount(0);
    const stateAfter = await request.get(api + stateUrl, { headers: admin });
    const snapshotAfter = await stateAfter.json();
    expect(snapshotAfter.captures).toEqual(snapshotBefore.captures);
    expect(snapshotAfter.assets).toEqual(snapshotBefore.assets);
    expect(snapshotAfter.jobs).toEqual(snapshotBefore.jobs);
  } finally {
    const restored = await request.put(api + "/roles/OPERATOR", { headers: admin, data: {
      name: operator.name, permissions: operator.permissions, expected_revision: granted.revision,
    } });
    expect(restored.ok(), await restored.text()).toBeTruthy();
  }
});
