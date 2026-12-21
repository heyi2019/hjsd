import { screenshotSamples } from "../support/weibo-screenshots";
import { chromium, expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { admin, api } from "../support/modal-workflows";
import { denyProxy } from "./weibo-offline";


const folder = path.resolve(__dirname, "../../../desktop/workbench/weibo_publisher");
const test = base.extend<{ panel: Page }>({
  panel: async ({}, use) => {
    const proxy = await denyProxy();
    let browser: BrowserContext | undefined;
    try {
      browser = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
        args: [`--proxy-server=http://127.0.0.1:${proxy.port}`, "--disable-quic",
          "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1"] });
      await browser.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://127.0.0.1:5188") return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<title>本机采集</title>" });
        if (!/^\/(chrome\/)?[a-zA-Z]+\.js$/.test(url.pathname)) return route.abort();
        return route.fulfill({ contentType: "text/javascript", body: readFileSync(path.join(folder, url.pathname)) });
      });
      const page = await browser.newPage();
      await page.goto("http://127.0.0.1:5188/");
      await use(page);
    } finally {
      await browser?.close();
      await new Promise<void>((resolve, reject) => proxy.server.close(error => error ? reject(error) : resolve()));
    }
  },
});

test("微博定价保留旧百分比，按分四舍五入且固定加价不使用缺失或非折后价格", async ({ panel }) => {
  // LOCAL_MODULE_E2E：浏览器加载现行共享定价模块。
  const result = await panel.evaluate(async () => {
    const { salePrice } = await import(new URL("./listingDraft.js",location.href).href);
    const item = { warehouse:true, discounted:true, cost:"10.05", original:"150", display:"180" };
    const fixed = { mode:"fixed", fixed:"0.02" };
    return [
      salePrice(item,"10"),
      salePrice(item,{mode:"percent",markup:"10"}),
      salePrice(item,fixed),
      salePrice({...item,cost:"999999999.97"},fixed),
      salePrice({...item,cost:"999999999.98"},fixed),
      salePrice({...item,cost:""},fixed),
      salePrice({...item,cost:"0.00"},fixed),
      salePrice({...item,warehouse:false},fixed),
      salePrice({...item,discounted:false},fixed),
    ];
  });
  expect(result).toEqual(["11.06","11.06","10.07","999999999.99","","","","",""]);
});

test("微博定价仅接受一到十二个合法档位，未识别的规则不会退回默认比例", async ({ panel }) => {
  // LOCAL_MODULE_E2E：浏览器加载现行共享定价模块。
  const results = await panel.evaluate(async () => {
    const { checkMarkup, salePrice } = await import(new URL("./listingDraft.js",location.href).href);
    const item = { warehouse:true, discounted:true, cost:"11.05" };
    const tiers = Array.from({length:12}, (_,i) => ({ min:String(i), rate:String(i+1) }));
    const rules = [
      {mode:"tiers",tiers:tiers.slice(0,1)},
      {mode:"tiers",tiers},
      {mode:"tiers",tiers:[]},
      {mode:"tiers",tiers:[...tiers,{min:"12",rate:"3"}]},
      {mode:"tiers",tiers:[{min:"0",rate:"10"},{min:"0.00",rate:"1"}]},
      {mode:"fixed",fixed:"1.111"},
      {mode:"fixed",fixed:"1e2"},
      {mode:"percent",markup:"10000"},
      {mode:"other",markup:"10"},
    ];
    return rules.map(rule => {
      try { return salePrice(item,checkMarkup(rule)); }
      catch (error) { return (error as Error).message; }
    });
  });
  expect(results).toEqual(["11.16","12.38",
    expect.stringContaining("分段"),expect.stringContaining("分段"),expect.stringContaining("递增"),
    expect.stringContaining("固定加价"),expect.stringContaining("固定加价"),
    expect.stringContaining("加价比例"),expect.stringContaining("定价")]);
});

test("氪金自定义上架时段按北京时间包含结束分钟，价格精确到分，拒绝错日和非折后价",async ({ panel: page }) => {
  // LOCAL_MODULE_E2E：直接在隔离 Chromium 中执行本机只读扩展当前筛选模块。
  const result=await page.evaluate(async()=>{
    const moduleUrl="/chrome/collectionFilters.js";
    const {collectionFilter,listedTime,formatBeijing}=await import(moduleUrl);
    const check=collectionFilter({within:"custom",from:"2026-12-18T00:00",until:"2026-12-18T00:01",minCost:"2000.01"},
      Date.parse("2026-12-18T00:00:00Z"));
    const base={warehouse:true,discounted:true,cost:"2000.01",listedAt:"2026-12-18 00:00:00"};
    return [
      check(base),check({...base,listedAt:"2026年12月18日 00:01:59"}),check({...base,listedAt:"2026/12/18 00:02"}),
      check({...base,listedAt:"2026-11-31 00:01"}),check({...base,listedAt:"2026-12-18"}),
      check({...base,cost:"2000"}),check({...base,discounted:false}),
      formatBeijing(listedTime("2026-12-18 00:01")),listedTime(base.listedAt)
    ];
  });
  expect(result).toEqual(["","","time","unknown","unknown","price","price","2026-12-18 00:01",Date.parse("2026-12-17T16:00:00Z")]);
});


async function verifyImages(panel: Page, input: string[], expected: string[]) {
  const samples = await screenshotSamples(panel);
  await panel.route("https://file.kejinlianmeng.com/**", route => {
    const key = new URL(route.request().url()).pathname.slice(1) as keyof typeof samples;
    return route.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "*" },
      body: Buffer.from(samples[key], "base64") });
  });
  const result = await panel.evaluate(async ({ input, expected }) => {
    const modules = ["/chrome/merchantPhotos.js", "/collage.js"];
    const { photos } = await import(modules[0]);
    const { collage } = await import(modules[1]);
    const urls = (keys: string[]) => keys.map(k => "https://file.kejinlianmeng.com/" + k);
    const { images, filtered } = await photos(urls(input));
    const original = images.slice();
    const combined = images.length ? await collage(images.map((src: string) => ({ src }))) : "";
    const reference = await Promise.all([...new Set(expected)].map(async key =>
      [key, (await photos(urls([key]))).images[0]]));
    const byName = Object.fromEntries(reference);
    return { filtered, count: images.length, jpeg: combined.startsWith("data:image/jpeg;base64,"),
      ordered: expected.every((key, i) => images[i] === byName[key] && original[i] === images[i]) };
  }, { input, expected });
  expect(result).toEqual({ filtered: input.length - expected.length, count: expected.length,
    jpeg: !!expected.length, ordered: true });
}

test("氪金联盟商品只有两张截图时也自动拼图，保留两张原图", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, ["phone", "wide"], ["phone", "wide"]);
});

test("氪金联盟商品正好20张时自动拼图，防止跨商品混图", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, Array(10).fill(["phone", "wide"]).flat(), Array(10).fill(["phone", "wide"]).flat());
});

test("微博铺货自动过滤同尺寸展示封面和竖版图鉴，只将手机截图按原顺序拼成一张", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, ["phone", "cover", "wide", "poster"], ["phone", "wide"]);
});

test("微博铺货只有展示图时提示无手机截图且禁止回退到展示图", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, ["cover", "poster"], []);
});

test("微博铺货混排手机和模拟器截图时过滤带边框的系统封面，按原顺序合并并保留原图", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, ["framedCover", "emulator", "cover", "phone"], ["emulator", "phone"]);
});

test("微博铺货识别蓝色发光边框展示图并保留同尺寸蓝色游戏画面", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  await verifyImages(panel, ["phone", "blueCover", "blueGame", "emulator"], ["phone", "blueGame", "emulator"]);
});

test("氪金采集按折后价含边界、系统和上架时间筛选，缺失时间跳过且不把更新当上架", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  const result = await panel.evaluate(async () => {
    const file = "/chrome/collectionFilters.js";
    const { collectionFilter } = await import(file);
    const now = Date.parse("2026-12-15T04:00:00Z");
    const filter = collectionFilter({ minCost: "2000", maxCost: "2100", system: "iq", within: "24" }, now);
    const row = { warehouse: true, discounted: true, game: "王者荣耀/苹果QQ", cost: "2000", listedAt: "2026-12-14 12:00" };
    const invalid = [{ minCost: "1.001" }, { minCost: "3", maxCost: "2" },
      { within: "custom", from: "2026-12-14 12:00", until: "2026-12-13 12:00" }];
    return [filter(row), filter({ ...row, cost: "2100" }), filter({ ...row, cost: "2100.01" }),
      filter({ ...row, game: "王者荣耀/安卓QQ" }), filter({ ...row, listedAt: "", updatedAt: now }),
      filter({ ...row, listedAt: "2026-12-14 11:59:59" }),
      ...invalid.map(rule => { try { collectionFilter(rule, now); return false; } catch { return true; } })];
  });
  expect(result).toEqual(["", "", "price", "system", "unknown", "time", true, true, true]);
});

test("微博定价分段按折后提货价选档，起点当分切换，重开不改变档位", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  const quote = () => panel.evaluate(async () => {
    const file = "/listingDraft.js";
    const { salePrice, publicFacts, validatePricing } = await import(file);
    const pricing = JSON.parse(localStorage.getItem("pricing")!);
    const prices = ["99.99", "100", "100.01"].map(cost =>
      salePrice({ warehouse: true, discounted: true, cost, original: "999" }, pricing));
    const invalid = [{ mode: "percent", markup: "-1" }, { mode: "fixed", fixed: "1.001" },
      { mode: "tiers", tiers: [{ min: "1", rate: "10" }] }];
    return [prices, invalid.map(rule => { try { validatePricing(rule); return false; } catch { return true; } }),
      publicFacts({ title: "商户编号99887766 V10 442皮肤【传说皮肤】：英雄-皮肤【售价】：8888元" })];
  });
  await panel.evaluate(() => localStorage.setItem("pricing", JSON.stringify({
    mode: "tiers", tiers: [{ min: "0", rate: "10" }, { min: "100", rate: "20" }],
  })));
  const first = await quote();
  expect(first).toEqual([["109.99", "120.00", "120.01"], [true, true, true], "V10 442皮肤 【传说】皮肤（英雄）"]);
  await panel.reload();
  expect(await quote()).toEqual(first);
});

test("商品管理价格更新时间按北京时间到秒，同价核对、下架和已读都不改时间", async ({ panel }) => {
  // LOCAL_MODULE_E2E
  const result = await panel.evaluate(async () => {
    const file = "/merchantSnapshot.js", time = "/chrome/collectionFilters.js";
    const { updateSnapshot, unavailable } = await import(file);
    const { formatBeijing } = await import(time);
    const row: any = { warehouse: true, discounted: true, cost: "100", shelfStatus: "在售", privatePrice: "220", count: 2 };
    updateSnapshot(row, { cost: "100.00", status: "在售" });
    const initial = row.priceUpdatedAt;
    updateSnapshot(row, { cost: "90", original: "150", status: "在售" });
    const first = row.priceAlert;
    updateSnapshot(row, { cost: "95.50", original: "135", status: "在售" });
    const second = row.priceAlert;
    const updated = row.priceUpdatedAt;
    delete row.priceAlert;
    updateSnapshot(row, { cost: "95.5", status: "已下架" });
    updateSnapshot(row, { status: "未命中" });
    return { initial: initial ?? null, fresh: first.id !== second.id, changes: second.changes,
      timestamp: formatBeijing(row.priceUpdatedAt, true), expected: new Date(updated + 28800000).toISOString().slice(0, 19).replace("T", " "),
      offline: unavailable(row), row };
  });
  expect(result.initial).toBeNull();
  expect(result.fresh).toBe(true);
  expect(result.changes).toEqual([expect.objectContaining({ label: "折后提货价", delta: "+5.50" }),
    expect.objectContaining({ label: "原价", delta: "-15.00" })]);
  expect(result.timestamp).toBe(result.expected);
  expect(result.offline).toBe(true);
  expect(result.row).toMatchObject({ cost: "95.5", privatePrice: "220", count: 2, shelfStatus: "已下架", syncIssue: "缺少明确状态" });
  expect(result.row.priceAlert).toBeUndefined();
});

test("ERP 只采集后直接展示商品列表和折后提货价、上架及采集时间，无需入队", async ({ request }) => {
  // ERP_OFFLINE_E2E：保留冻结编号，所有平台页面由本机假站提供。
  const folder = path.resolve(__dirname, "../../../desktop/workbench/weibo_publisher/chrome");
  const certDir = mkdtempSync(path.join(tmpdir(), "weibo-offline-"));
  let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  const seen: string[] = [];
  let server: ReturnType<typeof createServer> | undefined;
  let expired = false;
  let screenshot = Buffer.alloc(0);
  const proxy = await denyProxy();
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=kejinlianmeng.com", "-keyout", path.join(certDir, "server.key"),
      "-out", path.join(certDir, "server.crt")], { stdio: "ignore" });
    server = createServer({ key: readFileSync(path.join(certDir, "server.key")), cert: readFileSync(path.join(certDir, "server.crt")) }, (req, res) => {
      seen.push(req.url ?? "");
      if (req.url === "/test.jpg") {
        res.setHeader("Content-Type", "image/png");
        return res.end(screenshot);
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (req.url === "/u/login") return res.end('<div class="Login__protocol">模拟登录页</div>');
      if (req.url === "/panel") return res.end('<a href="/account/recycle_warehouse/index/kr?game_id=1">号库提号</a>');
      if (req.url?.startsWith("/account/recycle_warehouse/index/kr")) {
        if (expired) {
          res.writeHead(302, { Location: "/u/login" });
          return res.end();
        }
        const searched = new URL(req.url, "https://kejinlianmeng.com").searchParams.get("goods") === "710004";
        return res.end(`
        <a href="?game_id=1&page=2">下一页</a>
        <input placeholder="商品编号"><button onclick="location.href='?game_id=1&goods='+document.querySelector('input').value">搜索</button>
        <table><thead><tr><th>商品编号</th><th>折后提货价</th><th>状态</th><th>游戏类型</th><th>商品描述</th><th>原价</th><th>上架时间</th><th>营地ID</th><th>选号网展示价</th><th>登录密码</th></tr></thead>
        <tbody>${searched ? '<tr><td>710004</td><td>105.00</td><td>在售</td><td>王者荣耀 / 安卓QQ</td><td><a href="/account/recycle_warehouse/kr_detail/710004">搜索账号</a></td><td>155.00</td><td>2026-12-20 10:30</td><td>445566</td><td>188</td><td>DO_NOT_COLLECT</td></tr>' : `<tr><td>710001</td><td>100.00</td><td>在售</td><td>王者荣耀 / 安卓QQ</td><td><a href="/account/recycle_warehouse/kr_detail/710001">测试账号</a></td><td>150.00</td><td>2026-12-20 10:30</td><td>445566</td><td>188</td><td>DO_NOT_COLLECT</td></tr>
        <tr><td>710005</td><td>100.00</td><td>在售</td><td>王者荣耀</td><td>冲突商品</td><td>150</td><td></td><td>445566</td><td>188</td><td>DO_NOT_COLLECT</td></tr>
        <tr><td>710002</td><td>200.00</td><td>在售</td><td>王者荣耀 / 安卓QQ</td><td>超出价格</td><td>250.00</td><td>2026-12-20 10:30</td><td>445566</td><td>188</td><td>DO_NOT_COLLECT</td></tr>
        <tr><td>710003</td><td>90.00</td><td>已下架</td><td>王者荣耀 / 安卓QQ</td><td>不可售</td><td>140.00</td><td>2026-12-20 10:30</td><td>445566</td><td>188</td><td>DO_NOT_COLLECT</td></tr>`}</tbody></table>`);
      }
      if (req.url === "/account/recycle_warehouse/kr_detail/710001") return res.end(`
        <table><tr><td>商品编号</td><td>710001</td></tr><tr><td>商品状态</td><td>在售</td></tr>
        <tr><td>商品描述</td><td>公开账号资料</td></tr><tr><td>游戏截图</td><td><img src="https://file.kejinlianmeng.com/test.jpg"></td></tr></table>`);
      if (req.url === "/account/recycle_warehouse/kr_detail/710004") return res.end(`
        <table><tr><td>商品编号</td><td>710004</td></tr><tr><td>商品状态</td><td>在售</td></tr>
        <tr><td>商品描述</td><td>搜索所得资料</td></tr><tr><td>游戏截图</td><td><img src="https://file.kejinlianmeng.com/test.jpg"></td></tr></table>`);
      if (req.url?.endsWith("/710005")) return res.end(`<table><tr><td>商品编号</td><td>710005</td></tr>
        <tr><td>营地ID</td><td>999999</td></tr><tr><td>游戏截图</td><td><img src="https://file.kejinlianmeng.com/test.jpg"></td></tr></table>`);
      res.statusCode = 404; res.end();
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("离线站点未启动");
    browser = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
      args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`, `--proxy-server=http://127.0.0.1:${proxy.port}`,
        "--proxy-bypass-list=kejinlianmeng.com;file.kejinlianmeng.com", "--disable-quic",
        "--ignore-certificate-errors", `--host-resolver-rules=MAP kejinlianmeng.com 127.0.0.1:${address.port},MAP file.kejinlianmeng.com 127.0.0.1:${address.port},MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`] });
    const teams = await request.get(api + "/teams", { headers: admin });
    expect(teams.ok()).toBeTruthy();
    if (!(await teams.json()).length) {
      const created = await request.post(api + "/teams", { headers: admin, data: { name: "本地采集测试工作室" } });
      expect(created.ok(), await created.text()).toBeTruthy();
    }
    const initial = await request.get(api + "/workbench/weibo/state", { headers: admin });
    const previous = await initial.json();
    const frontend = `http://127.0.0.1:${process.env.ERP_E2E_FRONTEND_PORT}`;
    await browser.route("http://127.0.0.1:5188/**", async route => {
      const url = new URL(route.request().url());
      if (route.request().method() === "POST" && url.pathname.startsWith("/api/workbench/weibo/commands")) return route.abort();
      const response = await route.fetch({ url: frontend + url.pathname + url.search });
      return route.fulfill({ response });
    });
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    const merchant = await browser.newPage();
    await merchant.goto("https://kejinlianmeng.com/u/login");
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:5188/#/workbench/weibo");
    screenshot = Buffer.from((await screenshotSamples(page)).phone, "base64");
    const external = await page.evaluate(async () => {
      try { await fetch("https://example.com/"); return true; } catch { return false; }
    });
    expect(external).toBe(false);
    const directIp = await page.evaluate(async () => {
      try { await fetch("http://203.0.113.1/"); return true; } catch { return false; }
    });
    expect(directIp).toBe(false);
    await expect.poll(proxy.blocked).toBeGreaterThan(0);
    const status = () => page.evaluate(async id => (window as any).chrome.runtime.sendMessage(id, "connection-status"), new URL(worker.url()).host);
    await expect.poll(async () => (await status()).merchant).toBe("login");
    await merchant.goto("https://kejinlianmeng.com/panel");
    await expect.poll(async () => (await status()).merchant).toBe("panel");
    expired = true;
    const denied = await page.evaluate(async id => (window as any).chrome.runtime.sendMessage(id, {
      action: "wangzhe-page", page: 1, at: Date.now(), filters: {},
    }), new URL(worker.url()).host);
    expect(denied).toEqual({ error: "login" });
    expired = false;
    const result = await page.evaluate(async id => (window as any).chrome.runtime.sendMessage(id, {
      action: "wangzhe-page", page: 1, at: Date.now(), filters: { minCost: "100", maxCost: "100" },
    }), new URL(worker.url()).host);
    expect(result).toMatchObject({ items: [expect.objectContaining({ goods: "710001", cost: "100.00", title: "公开账号资料" })], next: true });
    expect(result.items[0]).toMatchObject({ original: "150.00", display: "188", camp: "445566" });
    expect(JSON.stringify(result)).not.toContain("DO_NOT_COLLECT");
    expect(seen).toContain("/account/recycle_warehouse/kr_detail/710005");
    expect(seen).toContain("/account/recycle_warehouse/kr_detail/710001");
    expect(seen.some(url => url.includes("710002") || url.includes("710003"))).toBe(false);
    const photo = (goods: string) => page.evaluate(async ([id, batch, target]) => (window as any).chrome.runtime.sendMessage(id, {
      action: "wangzhe-photos", batch, goods: target,
    }), [new URL(worker.url()).host, result.batch, goods]);
    expect(await photo("710002")).toEqual({ error: "expired" });
    const images = await photo("710001");
    expect(images.images).toHaveLength(1);
    expect(images.images[0]).toMatch(/^data:image\/jpeg;base64,/);
    expect(await photo("710001")).toEqual({ error: "expired" });
    const searched = await page.evaluate(async id => (window as any).chrome.runtime.sendMessage(id, {
      action: "wangzhe-page", page: 1, at: Date.now(), filters: {}, goods: ["710004"],
    }), new URL(worker.url()).host);
    expect(searched).toMatchObject({ items: [expect.objectContaining({ goods: "710004", title: "搜索所得资料" })], next: false });
    expect(seen).toContain("/account/recycle_warehouse/kr_detail/710004");
    const invalid = await page.evaluate(async id => (window as any).chrome.runtime.sendMessage(id, {
      action: "wangzhe-page", page: 1, at: Date.now(), filters: {}, goods: ["not-an-id"],
    }), new URL(worker.url()).host);
    expect(invalid).toEqual({ error: "request" });
    await page.getByLabel("最低提货价").fill("100");
    await page.getByLabel("最高提货价").fill("100");
    const schedule = page.getByRole("button", { name: "1 分钟后采集一次" });
    const beforeSchedule = seen.length;
    await schedule.click();
    await page.getByRole("button", { name: "取消本次定时" }).click();
    await expect(schedule).toBeVisible();
    await expect(page.getByLabel("最低提货价")).toHaveValue("100");
    expect(seen).toHaveLength(beforeSchedule);
    await page.getByLabel("采集页数").fill("2");
    await page.getByRole("button", { name: "按条件采集" }).click();
    await expect(page.getByText(/已同步 1 件王者荣耀商品、1 张游戏截图，未入队/)).toBeVisible();
    expect(seen.some(url => url.endsWith("&page=2"))).toBe(true);
    const state = await request.get(api + "/workbench/weibo/state", { headers: admin });
    expect(state.ok()).toBeTruthy();
    const snapshot = await state.json();
    expect(snapshot.captures.map((item: { goods: string }) => item.goods)).toContain("710001");
    expect(snapshot.assets.find((item: { storageKey: string }) => item.storageKey === "shots:710001").images).toHaveLength(1);
    expect(snapshot.jobs).toEqual(previous.jobs);
    expect(JSON.stringify(snapshot)).not.toContain("DO_NOT_COLLECT");
    await page.getByRole("tab", { name: "商品管理" }).click();
    const product = page.getByRole("table", { name: "共享商品" }).getByRole("row").filter({ hasText: "710001" });
    await expect(product).toContainText("100.00");
    await expect(product).toContainText("150.00");
    await expect(product).toContainText("2026-12-20 10:30");
    await product.getByRole("button", { name: "编辑" }).click();
    const editor = page.getByRole("dialog", { name: "编辑商品 · 710001" });
    await expect(editor).toContainText("建议售价 110.00");
    await editor.getByRole("button", { name: "取消" }).click();
    await merchant.close();
    await expect.poll(async () => (await status()).merchant).toBe("unknown");
  } finally {
    await browser?.close();
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    await new Promise<void>((resolve, reject) => proxy.server.close(error => error ? reject(error) : resolve()));
    rmSync(certDir, { recursive: true, force: true });
  }
});
