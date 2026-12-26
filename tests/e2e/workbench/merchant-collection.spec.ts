import { screenshotSamples } from "../support/weibo-screenshots";
import { chromium, expect, test } from "@playwright/test";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { admin, api } from "../support/modal-workflows";
import { denyProxy } from "./weibo-offline";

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
