import { chromium, expect, test as base, type BrowserContext } from "@playwright/test";
import { admin, api } from "../support/modal-workflows";
import { screenshotSamples } from "../support/weibo-screenshots";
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

test("本机 ERP 微博铺货支持键盘切换五个页签，队列与记录分开计数，重新连接保留发布设置", async ({ request, isolated }) => {
  // ERP_OFFLINE_E2E
  const page = await isolated.newPage();
  const current = await request.get(api + stateUrl, { headers: admin });
  expect(current.ok()).toBeTruthy();
  const initial = await current.json();
  const jobs = [
    { id: crypto.randomUUID(), goods: "710001", code: "YYW701", status: "ready", batch: crypto.randomUUID(), price: "110.00", payload: { copy: "测试文案", url: "https://weibo.com/p/100808x" } },
    { id: crypto.randomUUID(), goods: "710002", code: "YYW702", status: "sent", batch: crypto.randomUUID(), price: "120.00", payload: { copy: "历史文案", url: "https://weibo.com/p/100808x" } },
  ];
  const saved = await request.put(api + stateUrl, { headers: admin, data: { ...initial, jobs } });
  expect(saved.ok(), await saved.text()).toBeTruthy();

  let publishRequests = 0;
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/workbench/weibo/commands") && req.postDataJSON()?.action === "publish") publishRequests++;
  });
  await page.goto("/#/workbench/weibo");
  await expect(page.getByRole("tab")).toHaveCount(5);
  const capture = page.getByRole("tab", { name: "商品采集" });
  await capture.focus();
  await capture.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "商品管理" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "发布队列" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "发布队列" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("YYW701", { exact: true })).toBeVisible();
  await expect(page.getByText("YYW702", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "确认发布" }).click();
  const confirmation = page.getByRole("dialog", { name: "确认公开发布微博？" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "取消" }).click();
  await expect(confirmation).toBeHidden();
  expect(publishRequests).toBe(0);
  await page.getByRole("tab", { name: "发布记录" }).click();
  await expect(page.getByText("YYW702", { exact: true })).toBeVisible();
  await expect(page.getByText("YYW701", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "发布设置" }).click();
  await page.getByLabel("发布间隔（秒）").fill("120");
  await page.getByLabel("每日发布上限（条）").fill("7");
  const update = page.waitForResponse(response => response.url().endsWith("/workbench/weibo/state") && response.request().method() === "PUT");
  await page.getByRole("button", { name: "保存发布频率" }).click();
  expect((await update).ok()).toBeTruthy();
  await page.reload();
  await page.getByRole("tab", { name: "发布设置" }).click();
  await expect(page.getByLabel("发布间隔（秒）")).toHaveValue("120");
  await expect(page.getByLabel("每日发布上限（条）")).toHaveValue("7");
  const persisted = await request.get(api + stateUrl, { headers: admin });
  expect((await persisted.json()).settings).toMatchObject({ interval: "120", daily: "7" });
  const productUrl = api + "/workbench/weibo/products";
  for (const [syncedAt, cost] of [[1, "100.00"], [2, "90.00"]] as const) {
    const sync = await request.post(productUrl + "/sync", { headers: admin, data: {
      items: [{ goods: "710011", capture: { syncedAt, cost, game: "王者荣耀", shelfStatus: "在售" } }],
    } });
    expect(sync.ok(), await sync.text()).toBeTruthy();
  }
  await page.getByRole("tab", { name: "商品管理" }).click();
  const product = page.getByRole("row").filter({ hasText: "710011" });
  await expect(product).toContainText("90.00");
  await expect(product).toContainText("下跌");
  await product.getByRole("button", { name: "标为已读" }).click();
  await expect(product.getByRole("button", { name: "标为已读" })).toHaveCount(0);
  const products = await request.get(productUrl, { headers: admin });
  const record = (await products.json()).items.find((item: { goods: string }) => item.goods === "710011");
  expect(record.capture.cost).toBe("90.00");
  expect(record.priceAlert).toBeUndefined();
  expect(publishRequests).toBe(0);
});

test("微博商品管理按商品汇总多超话，搜索筛选和编辑内部资料不改写发布任务", async ({ request, isolated }) => {
  // ERP_OFFLINE_E2E
  const products = api + "/workbench/weibo/products";
  const synced = await request.post(products + "/sync", { headers: admin, data: { items: [
    { goods: "740001", capture: { syncedAt: 1, cost: "100.00", game: "王者荣耀", shelfStatus: "在售" } },
    { goods: "740002", capture: { syncedAt: 1, cost: "200.00", game: "其他游戏", shelfStatus: "已下架" } },
  ] } });
  expect(synced.ok(), await synced.text()).toBeTruthy();
  const state = await request.get(api + stateUrl, { headers: admin });
  const snapshot = await state.json();
  const jobs = ["a", "b"].map((topic, index) => ({
    id: crypto.randomUUID(), goods: "740001", code: "YYW740", status: index ? "sent" : "ready",
    batch: crypto.randomUUID(), price: "110.00", payload: { copy: "测试文案", url: "https://weibo.com/p/100808" + topic.repeat(32) },
  }));
  const saved = await request.put(api + stateUrl, { headers: admin, data: { ...snapshot, jobs } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const persisted = await request.get(api + stateUrl, { headers: admin });
  const before = (await persisted.json()).jobs;
  const page = await isolated.newPage();
  await page.goto("/#/workbench/weibo");
  await page.getByRole("tab", { name: "商品管理" }).click();
  const table = page.getByRole("table", { name: "共享商品" });
  await expect(table.getByRole("row").filter({ hasText: "740001" })).toHaveCount(1);
  await expect(table.getByRole("row").filter({ hasText: "740002" })).toHaveCount(1);
  await page.getByLabel("搜索商品").fill("740001");
  await expect(table.getByRole("row").filter({ hasText: "740001" })).toHaveCount(1);
  await expect(table.getByRole("row").filter({ hasText: "740002" })).toHaveCount(0);
  await page.getByLabel("搜索商品").clear();
  await page.getByRole("combobox", { name: "筛选货源状态" }).click();
  await page.getByRole("option", { name: "在售", exact: true }).click();
  await expect(table.getByRole("row").filter({ hasText: "740001" })).toHaveCount(1);
  await expect(table.getByRole("row").filter({ hasText: "740002" })).toHaveCount(0);
  await table.getByRole("row").filter({ hasText: "740001" }).getByRole("button", { name: "编辑" }).click();
  const editor = page.getByRole("dialog", { name: "编辑商品 · 740001" });
  await editor.getByLabel("我方编码").fill("YYW740");
  await editor.getByLabel("微博售价").fill("110.00");
  await editor.getByLabel("同行名称").fill("内部资料");
  const changed = page.waitForResponse(response => response.url().endsWith("/weibo/products/740001") && response.request().method() === "PATCH");
  await editor.getByRole("button", { name: "保存商品" }).click();
  expect((await changed).ok()).toBeTruthy();
  const after = await request.get(api + stateUrl, { headers: admin });
  expect((await after.json()).jobs).toEqual(before);
  expect(JSON.stringify(before)).not.toContain("内部资料");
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

test("ERP 商品共享打开最新档案，另一台修改后阻止覆盖且保留当前草稿", async ({ request, isolated }) => {
  // ERP_OFFLINE_E2E
  const page = await isolated.newPage();
  const products = api + "/workbench/weibo/products";
  const synced = await request.post(products + "/sync", { headers: admin, data: {
    items: [{ goods: "720001", capture: { syncedAt: 1, cost: "100.00", game: "王者荣耀", shelfStatus: "在售" } }],
  } });
  expect(synced.ok(), await synced.text()).toBeTruthy();
  const initial = await request.patch(products + "/720001", { headers: admin, data: {
    code: "YYW720", price: "110.00", privatePrice: null, peer: null, peerCode: null,
    expectedVersion: null, expectedCost: "100.00",
  } });
  expect(initial.ok(), await initial.text()).toBeTruthy();
  const other = await isolated.newPage();
  for (const tab of [page, other]) {
    await tab.goto("/#/workbench/weibo");
    await tab.getByRole("tab", { name: "商品管理" }).click();
    await tab.getByRole("row").filter({ hasText: "720001" }).getByRole("button", { name: "编辑" }).click();
  }
  const first = page.getByRole("dialog", { name: "编辑商品 · 720001" });
  const second = other.getByRole("dialog", { name: "编辑商品 · 720001" });
  await expect(first.getByLabel("我方编码")).toHaveValue("YYW720");
  await expect(second.getByLabel("微博售价")).toHaveValue("110.00");
  await first.getByLabel("我方编码").fill("YYW721");
  const saved = page.waitForResponse(response => response.url().endsWith("/weibo/products/720001") && response.request().method() === "PATCH");
  await first.getByRole("button", { name: "保存商品" }).click();
  expect((await saved).status()).toBe(200);
  await second.getByLabel("我方编码").fill("YYW722");
  const conflict = other.waitForResponse(response => response.url().endsWith("/weibo/products/720001") && response.request().method() === "PATCH");
  await second.getByRole("button", { name: "保存商品" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(second.getByRole("alert")).toBeVisible();
  await expect(second.getByLabel("我方编码")).toHaveValue("YYW722");
  const listed = await request.get(products, { headers: admin });
  expect((await listed.json()).items.find((item: { goods: string }) => item.goods === "720001").product.code).toBe("YYW721");
});

test("微博商品载入审核优先保留已选档案配图，拦截采集标题和手填文案中的内部资料", async ({ request, isolated }) => {
  // ERP_OFFLINE_E2E
  const page = await isolated.newPage();
  const image = "data:image/png;base64," + (await screenshotSamples(page)).phone;
  const current = await request.get(api + stateUrl, { headers: admin });
  const original = await current.json();
  const goods = "900008";
  const saved = await request.put(api + stateUrl, { headers: admin, data: {
    ...original,
    captures: [{ goods, syncedAt: 1, payload: { cost: "100", count: 1, warehouse: true, discounted: true,
      facts: "王者荣耀 PX5555 442818639", camp: "442818639", crab: "PX5555", peer: "机密同行", privatePrice: "98.88" } }],
    assets: [{ storageKey: "shots:" + goods, images: [image] }],
    jobs: [{ id: crypto.randomUUID(), batch: crypto.randomUUID(), goods, code: "YYW885", price: "110.00",
      status: "ready", payload: { url: "https://weibo.com/p/100808" + "a".repeat(32), count: 1 } }],
  } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const stale = await request.put(api + stateUrl, { headers: admin, data: original });
  expect(stale.status()).toBe(409);
  const other = await isolated.newPage();
  await other.goto("/#/workbench/weibo");
  await other.getByRole("tab", { name: "发布队列" }).click();
  await expect(other.getByText("YYW885", { exact: true })).toBeVisible();
  await page.goto("/#/workbench/weibo");
  await page.getByRole("button", { name: "生成预览", exact: true }).click();
  const editor = page.locator(".weibo-ops__editor");
  await expect(editor.getByLabel("我方编号")).toHaveValue("YYW885");
  await expect(editor.getByLabel("公开资料")).toHaveValue("");
  await expect(editor.getByRole("img", { name: "配图 1", exact: true }).first()).toHaveAttribute("src", image);
  await editor.getByLabel("发布售价").fill("110.00");
  await editor.getByLabel("公开资料").fill("王者荣耀 400皮肤");
  const copy = editor.getByPlaceholder("生成后可编辑");
  const add = editor.getByRole("button", { name: "加入队列" });
  for (const secret of ["PX5555", "442818639", "机密同行", goods]) {
    await copy.fill("YYW885 ¥110.00 王者荣耀 " + secret);
    await expect(add).toBeDisabled();
  }
  await editor.getByRole("button", { name: "生成文案" }).click();
  await expect(copy).toHaveValue(/YYW885/);
  await expect(add).toBeEnabled();
  await editor.getByRole("button", { name: "配图 1", exact: true }).click();
  await expect(add).toBeDisabled();
  await editor.getByRole("button", { name: "配图 1", exact: true }).click();
  await editor.getByRole("button", { name: "添加王者荣耀交易" }).click();
  const pending = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/weibo/commands"));
  await add.click();
  // 命令在测试路由中被拒绝，仅核对前端传出的公开资料。
  const command = (await pending).postDataJSON();
  expect(command.action).toBe("enqueue");
  expect(command.payload.draft).toMatchObject({ code: "YYW885", price: "110.00", sync: false });
  expect(command.payload.images).toEqual([image]);
  expect(JSON.stringify(command.payload.draft)).not.toMatch(/PX5555|442818639|机密同行|98\.88/);
});

test("ERP 切换深浅主题保留商品草稿，离开铺货路由断开内嵌页", async ({ isolated }) => {
  // ERP_OFFLINE_E2E
  const page = await isolated.newPage();
  await page.goto("/#/workbench/weibo");
  const topics = page.locator("#weibo-target-topics");
  await topics.fill("待审核的超话草稿");
  for (const name of ["深色", "浅色"]) {
    const toggle = page.getByRole("radiogroup", { name: "主题切换" }).getByRole("radio", { name });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(topics).toHaveValue("待审核的超话草稿");
  }
  await page.goto("/#/workbench");
  await expect(topics).toHaveCount(0);
  await expect(page.getByRole("region", { name: "微博铺货" })).toHaveCount(0);
});

test("ERP 保存加价比例和固定加价后重载，非法比例不覆盖已保存规则", async ({ isolated, request }) => {
  const page = await isolated.newPage();
  const current = await request.get(api + stateUrl, { headers: admin });
  const initial = await current.json();
  const saved = await request.put(api + stateUrl, { headers: admin, data: {
    ...initial, captures: [{ goods: "990008", syncedAt: 1,
      payload: { cost: "100", warehouse: true, discounted: true, game: "王者荣耀" } }],
  } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.goto("/#/workbench/weibo");
  const markup = page.getByLabel("加价比例（%）");
  const row = page.getByRole("table", { name: "采集结果" }).getByRole("row").filter({ hasText: "990008" });
  const persist = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(stateUrl) && r.request().method() === "PUT");
    await page.getByRole("button", { name: "保存采集设置" }).click();
    expect((await response).ok()).toBeTruthy();
    await page.reload();
  };
  await markup.fill("23");
  await persist();
  await expect(markup).toHaveValue("23");
  await expect(row).toContainText("123.00");
  await markup.fill("-1");
  await expect(page.getByText(/请填写有效的加价值/).first()).toBeVisible();
  await page.reload();
  await expect(markup).toHaveValue("23");
  await page.getByText("按比例加价", { exact: true }).click();
  await page.locator(".ant-select-item-option-content").filter({ hasText: /^固定加价$/ }).click();
  await page.getByPlaceholder("填写金额").fill("7.25");
  await persist();
  await expect(row).toContainText("107.25");
});
