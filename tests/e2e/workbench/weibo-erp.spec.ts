import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { screenshotSamples } from "../support/weibo-screenshots";

import { registerWeiboFixture } from "../support/weibo-fixture";
const fixture = registerWeiboFixture();
const local = "http://127.0.0.1:5188";
const workbench = "/#/workbench/weibo";
let browser: BrowserContext;
let erp: Page;
let extension: string;

test.beforeEach(async () => {
  const folder = fixture();
  browser = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  });
  await browser.route(/^https?:/, route => route.fulfill({
    contentType: "text/html", body: '<meta charset="utf-8"><style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style><div id="yyx-weibo-publisher"></div>',
  }));
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
  extension = "chrome-extension://" + new URL(worker.url()).host;
  erp = await browser.newPage();
});
test.afterEach(async () => { await browser?.close(); });

async function connect(url: string) {
  if (erp.url() === url) await erp.reload();
  else await erp.goto(url);
  await erp.evaluate(() => window.dispatchEvent(new Event("yyx:weibo:connect")));
}

test("本机 ERP 微博铺货支持键盘切换五个页签，队列与记录分开计数，重新连接保留发布设置", async () => {
  await connect(local + workbench);
  const ui = erp.frameLocator("#yyx-weibo-publisher iframe");
  await expect(ui.getByRole("tab")).toHaveCount(5);
  const capture = ui.getByRole("tab", { name: "商品采集" });
  const queue = ui.getByRole("tab", { name: "发布队列" });
  const history = ui.getByRole("tab", { name: "发布记录" });
  const settings = ui.getByRole("tab", { name: "发布设置" });
  await expect(capture).toHaveAttribute("aria-selected", "true");
  await expect(ui.locator("#topics")).toBeVisible();
  await expect(ui.locator("#limits")).toBeHidden();
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  await standalone.evaluate(async () => {
    const task = { goods: "9834573", code: "YYW001", price: "3700", count: 1, copy: "YYW001 ¥3700" };
    await (globalThis as any).chrome.storage.local.set({ jobs: [
      { ...task, id: "one", url: "https://weibo.com/p/100808" + "a".repeat(32), status: "ready" },
      { ...task, id: "two", url: "https://weibo.com/p/100808" + "b".repeat(32), status: "paused" },
      { ...task, id: "three", url: "https://weibo.com/p/100808" + "c".repeat(32), status: "sent" },
    ] });
  });
  await expect(queue).toContainText("2");
  await expect(history).toContainText("1");
  await capture.press("ArrowRight");
  await expect(ui.getByRole("tab", { name: "商品管理" })).toBeFocused();
  await erp.keyboard.press("ArrowRight");
  await expect(queue).toHaveAttribute("aria-selected", "true");
  await expect(ui.locator("#jobs article")).toHaveCount(2);
  await expect(ui.locator("#jobs [data-status=sent]")).toHaveCount(0);
  await expect(ui.locator("#timing")).toBeVisible();
  await queue.press("ArrowRight");
  await expect(history).toBeFocused();
  await expect(ui.locator("#history [data-status=sent]")).toBeVisible();
  await expect(ui.locator("#jobs")).toBeHidden();
  await history.press("End");
  await expect(settings).toBeFocused();
  await ui.locator("#interval").fill("120");
  await ui.locator("#daily").fill("7");
  await ui.locator("#daily").blur();
  await expect(standalone.locator("#daily")).toHaveValue("7");
  await expect(standalone.locator("#interval")).toHaveValue("120");
  await settings.press("Home");
  await expect(capture).toBeFocused();
  await connect("http://localhost:5188" + workbench);
  await settings.click();
  await expect(ui.locator("#interval")).toHaveValue("120");
  await expect(ui.locator("#daily")).toHaveValue("7");
});

test("本机 ERP 直接操作铺货助手，独立窗口与内嵌页面共用队列、配图和防重锁", async () => {
  await connect(local + workbench);
  const panel = erp.frameLocator("#yyx-weibo-publisher iframe");
  await expect(panel.getByRole("tab", { name: "商品采集" })).toHaveAttribute("aria-selected", "true");
  await erp.evaluate(() => window.dispatchEvent(new Event("yyx:weibo:connect")));
  await expect(erp.locator("iframe")).toHaveCount(1);
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  await expect(standalone.locator("#code")).toHaveValue("YYW001");
  await panel.locator("#wangzhe").click();
  await panel.getByRole("tab", { name: "商品管理" }).click();
  await panel.getByRole("button", { name: "新增商品" }).click();
  await expect(panel.locator("#code")).toHaveValue("YYW001");
  await expect(panel.locator("#sync")).not.toBeChecked();
  await panel.locator("#goods").fill("9834573");
  await panel.locator("#price").fill("3700");
  await panel.locator("#facts").fill("本地测试");
  await panel.locator("#copy").fill("YYW001 · ¥3700 · 本地测试");
  const { phone } = await screenshotSamples(erp);
  await panel.locator("#files").setInputFiles({ name: "phone.png", mimeType: "image/png", buffer: Buffer.from(phone, "base64") });
  await expect(panel.locator("#images img")).toHaveCount(1);
  await standalone.evaluate(async () => {
    await new Promise<void>(acquired => {
      void navigator.locks.request("weibo-queue", () => new Promise<void>(release => {
        window.addEventListener("unlock", () => release(), { once: true });
        acquired();
      }));
    });
  });
  await panel.locator("#add").click();
  await expect(panel.locator("#notice")).toContainText("另一个铺货页面");
  await standalone.evaluate(() => window.dispatchEvent(new Event("unlock")));
  await panel.locator("#add").click();
  await expect(standalone.locator("#jobs article")).toHaveCount(1);
  await expect(standalone.locator("#jobs")).toContainText("YYW001");
  await connect("http://localhost:5188" + workbench);
  await panel.getByRole("tab", { name: "发布队列" }).click();
  await expect(panel.locator("#jobs article")).toHaveCount(1);
  await expect(panel.locator("#jobs")).toContainText("待发布");
  await panel.locator("#jobs summary").first().click();
  await expect(panel.locator("#jobs img").first()).toHaveJSProperty("complete", true);
  await panel.getByRole("tab", { name: "商品管理" }).click();
  await panel.getByRole("button", { name: "新增商品" }).click();
  await expect(panel.locator("#sync")).not.toBeChecked();
});

test("其他站点、错误端口、非铺货路由和绕过连接直接加载均不能打开本机队列", async () => {
  for (const url of ["https://example.org" + workbench, "http://localhost:5189" + workbench, local + "/#/workbench"]) {
    await connect(url);
    await expect(erp.locator("iframe")).toHaveCount(0);
  }
  await erp.goto(local + workbench);
  await erp.evaluate(src => {
    const frame = document.createElement("iframe");
    frame.src = src;
    document.body.append(frame);
  }, extension + "/erp.html?scheduled=fake");
  await expect(erp.frameLocator("iframe").getByRole("alert")).toContainText("请从宜游轩");
  await expect(erp.frameLocator("iframe").locator("#jobs")).toHaveCount(0);
  expect(browser.pages().filter(page => page !== erp && page.url() !== "about:blank")).toHaveLength(0);
});

test("ERP 切换深浅主题保留商品草稿，离开铺货路由断开内嵌页", async () => {
  await connect(local + workbench);
  const ui = erp.frameLocator("#yyx-weibo-publisher iframe");
  await ui.getByRole("tab", { name: "商品管理" }).click();
  await ui.getByRole("button", { name: "新增商品" }).click();
  await expect(ui.locator("#code")).toHaveValue("YYW001");
  await expect(ui.locator("#facts")).toBeEditable();
  await ui.locator("#facts").fill("未入队的资料");
  await ui.getByRole("tab", { name: "发布设置" }).click();
  await expect(ui.locator("#facts")).toBeHidden();
  await ui.getByRole("tab", { name: "商品管理" }).click();
  await expect(ui.locator("#facts")).toBeVisible();
  await expect(ui.locator("#facts")).toHaveValue("未入队的资料");
  for (const theme of ["dark", "light"]) {
    await erp.evaluate(mode => {
      document.documentElement.dataset.theme = mode;
      document.documentElement.style.colorScheme = mode;
    }, theme);
    await expect(ui.locator("body")).toHaveCSS("background-color", theme === "dark" ? "rgb(17, 19, 24)" : "rgb(242, 242, 247)");
    await expect(ui.locator("#facts")).toHaveValue("未入队的资料");
  }
  await erp.evaluate(() => { location.hash = "/workbench"; });
  await expect(erp.locator("iframe")).toHaveCount(0);
});

test("微博商品管理按商品汇总多超话，搜索筛选和编辑内部资料不改写发布任务", async () => {
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  const task = { goods: "31317361", code: "YYW584", price: "1485.00", count: 0, copy: "YYW584 ¥1485.00 典藏", facts: "王者荣耀" };
  const jobs = ["ready", "sent"].map((status, i) => ({
    ...task, status, id: String(i), url: "https://weibo.com/p/100808" + String(i).repeat(32),
  }));
  await standalone.evaluate(async jobs => {
    await (globalThis as any).chrome.storage.local.set({ jobs, collected: [
      { goods: "31317361", camp: "2140772699", game: "王者荣耀/苹果QQ/默认服", cost: "1350", discounted: true, warehouse: true, count: 0 },
      { goods: "31326412", camp: "219537612", game: "王者荣耀/安卓QQ/默认服", count: 0 },
    ] });
  }, jobs);
  await connect(local + workbench);
  const ui = erp.frameLocator("iframe");
  await ui.getByRole("tab", { name: "商品管理" }).click();
  const table = ui.getByRole("table", { name: "商品管理" });
  for (const name of ["我方编码", "同行原编码", "营地", "原价", "系统", "同行名称", "螃蟹编码", "挂售价", "发布平台", "标题/文案", "状态"]) {
    await expect(table.getByRole("columnheader", { name, exact:true })).toBeVisible();
  }
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  const product = rows.filter({ hasText: "YYW584" });
  for (const value of ["2140772699", "iq", "微博", "典藏", "待发布", "微博提示发送成功"]) await expect(product).toContainText(value);
  await expect(product.locator("td.amount")).toHaveText(["1350","—","—"]);
  await ui.getByLabel("筛选系统").selectOption("aq");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("219537612");
  await ui.getByRole("button", { name: "重置" }).click();
  await ui.getByRole("searchbox").fill("2140772699");
  await expect(rows).toHaveCount(1);
  await product.getByRole("button", { name: "编辑" }).click();
  await expect(ui.locator("#price")).toHaveValue("1485.00");
  await expect(ui.getByLabel("原价（元）")).toHaveValue("");
  await expect(ui.getByLabel("挂售价（元）")).toHaveValue("");
  await ui.getByLabel("同行原编码").fill("P0007");
  await ui.getByLabel("原价（元）").fill("1239");
  await ui.getByLabel("同行名称", { exact: true }).fill("测试同行");
  await ui.getByLabel("螃蟹编码").fill("WWPL5333");
  await ui.getByLabel("挂售价（元）").fill("1501.80");
  await ui.getByRole("button", { name: "保存商品" }).click();
  await expect(product).toContainText("测试同行");
  await standalone.evaluate(async () => {
    const db = (globalThis as any).chrome.storage.local;
    const {collected} = await db.get("collected");
    collected[0].original = "1588.00";
    await db.set({collected});
  });
  await connect(local + workbench);
  await ui.getByRole("tab", { name: "商品管理" }).click();
  await ui.getByLabel("筛选同行").selectOption({label:"测试同行"});
  await expect(rows).toHaveCount(1);
  for (const value of ["P0007", "1239", "WWPL5333", "1501.80"]) await expect(product).toContainText(value);
  await expect(product.locator("td.amount")).toHaveText(["1350","1239","1501.80"]);
  expect(await standalone.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("jobs")).jobs)).toEqual(jobs);
  for (const width of [1440, 901, 720, 641]) {
    await erp.setViewportSize({ width, height: 682 });
    await erp.emulateMedia({ colorScheme: width === 720 ? "dark" : "light" });
    expect(await ui.locator("body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(product.getByRole("button", {name:"编辑"})).toBeInViewport();
  }
  const right = ui.getByRole("button", { name:"查看右侧列" });
  await expect(right).toBeEnabled({timeout:2000});
  await right.click();
  await expect(table.getByRole("columnheader", {name:"状态",exact:true})).toBeInViewport();
  await ui.getByRole("button",{name:"查看左侧列"}).click();
  await expect(table.getByRole("columnheader",{name:"同行原编码"})).toBeInViewport();
});

test("微博商品单独保存图文并保留编号，入队不携带底价和同行资料", async () => {
  await connect(local + workbench);
  const ui = erp.frameLocator("iframe");
  const manage = ui.getByRole("tab", { name: "商品管理" });
  await manage.click();
  await ui.getByRole("button", { name: "新增商品" }).click();
  await ui.locator("#goods").fill("8300458");
  await ui.locator("#facts").fill("王者荣耀");
  await ui.locator("#price").fill("3888");
  await ui.locator("#copy").fill("YYW001 ¥3888 王者荣耀");
  await ui.getByLabel("同行名称", {exact:true}).fill("机密同行");
  await ui.getByLabel("螃蟹编码").fill("PX5555");
  await ui.getByLabel("原价（元）").fill("3123.456");
  const {phone} = await screenshotSamples(erp);
  await ui.locator("#files").setInputFiles({name:"one.png",mimeType:"image/png",buffer: Buffer.from(phone,"base64")});
  await expect(ui.locator("#images img")).toHaveCount(1);
  await ui.getByRole("button", { name: "保存商品" }).click();
  await expect(ui.getByRole("alert")).toContainText("原价");
  await ui.getByLabel("原价（元）").fill("3123.45");
  await ui.getByLabel("挂售价（元）").fill("3601.07");
  await ui.getByRole("button", { name: "保存商品" }).click();
  await expect(ui.getByRole("table")).toContainText("机密同行");
  await connect(local + workbench);
  await ui.locator("#wangzhe").click();
  await manage.click();
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  await expect(standalone.locator("#code")).toHaveValue("YYW002");
  await expect(standalone.locator("#jobs article")).toHaveCount(0);
  await ui.getByRole("table").getByRole("button", { name: "编辑" }).click();
  await expect(ui.locator("#images img")).toHaveAttribute("src","data:image/png;base64,"+phone);
  await expect(ui.locator("#copy")).toHaveValue("YYW001 ¥3888 王者荣耀");
  await ui.locator("#add").click();
  await expect(standalone.locator("#jobs article")).toHaveCount(1);
  const result = await standalone.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("jobs")).jobs);
  expect(result[0]).toMatchObject({price:"3888",code:"YYW001",sync:false,status:"ready"});
  expect(JSON.stringify(result)).not.toMatch(/机密同行|3123|3601|PX5555/);
});

test("微博商品跨窗口编辑防止旧草稿覆盖，移除本机档案保留采集及配图", async () => {
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  const {phone} = await screenshotSamples(erp);
  await standalone.evaluate(async src => {
    await (globalThis as any).chrome.storage.local.set({
      collected:[{goods:"900008",facts:"王者荣耀",game:"王者荣耀/苹果微信/默认服",camp:"117665",count:1,filtered:0}],
      "shot:900008:0":src,
    });
  }, "data:image/png;base64,"+phone);
  await connect(local + workbench);
  const second = await browser.newPage();
  await second.goto("http://localhost:5188" + workbench);
  await second.evaluate(() => window.dispatchEvent(new Event("yyx:weibo:connect")));
  const [a,b] = [erp,second].map(page => page.frameLocator("iframe"));
  for (const ui of [a,b]) {
    await ui.getByRole("tab", {name:"商品管理"}).click();
    await ui.getByRole("table").getByRole("button", {name:"编辑"}).click();
    await expect(ui.locator("#images img")).toHaveCount(1);
    await expect(ui.getByRole("combobox",{name:"系统",exact:true})).toHaveValue("iv");
  }
  await a.getByLabel("同行名称",{exact:true}).fill("窗口一");
  await b.getByLabel("同行名称",{exact:true}).fill("窗口二");
  await a.getByRole("button",{name:"保存商品"}).click();
  await expect(a.getByRole("table")).toContainText("窗口一");
  await b.getByRole("button",{name:"保存商品"}).click();
  await expect(b.getByRole("alert")).toContainText("其他页面");
  await expect(b.getByLabel("同行名称",{exact:true})).toHaveValue("窗口二");
  await a.getByRole("table").getByRole("button",{name:"编辑"}).click();
  const remove = a.getByRole("button",{name:"移除本机档案"});
  await remove.click({timeout:3000});
  await a.getByRole("dialog").getByRole("button",{name:"取消"}).click();
  await expect(a.getByLabel("同行名称",{exact:true})).toHaveValue("窗口一");
  await remove.click();
  await a.getByRole("dialog").getByRole("button",{name:"确认移除"}).click();
  await expect(a.getByRole("table")).toContainText("已采集");
  await expect(a.getByRole("table")).not.toContainText("窗口一");
  const data = await standalone.evaluate(async () => (globalThis as any).chrome.storage.local.get(["shot:900008:0","productImages:900008","products"]));
  expect(data).toEqual({"shot:900008:0":"data:image/png;base64,"+phone,products:[]});
});

test("微博商品载入审核优先保留已选档案配图，拦截采集标题和手填文案中的内部资料", async () => {
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  const {phone} = await screenshotSamples(erp);
  await standalone.evaluate(async src => {
    await (globalThis as any).chrome.storage.local.set({
      collected:[{goods:"900008",facts:"王者荣耀 PX5555 442818639 400皮肤",camp:"442818639",count:1,filtered:0}],
      "shot:900008:0":src,
    });
  }, "data:image/png;base64,"+phone);
  await connect(local + workbench);
  const ui = erp.frameLocator("iframe");
  await ui.locator("#wangzhe").click();
  const review = ui.getByRole("button",{name:"载入审核"});
  await review.click();
  await expect(ui.locator("#facts")).toHaveValue("");
  await expect(ui.getByRole("alert")).toContainText("公开资料");
  await ui.locator("#price").fill("3666");
  await ui.getByLabel("螃蟹编码").fill("PX5555");
  await ui.locator("#facts").fill("王者荣耀 PX5555");
  await ui.locator("#generate").click();
  await expect(ui.getByRole("alert")).toContainText("螃蟹编码");
  await ui.locator("#facts").fill("王者荣耀");
  await ui.locator("#copy").fill("YYW001 ¥3666 苹果QQ 442818639");
  await ui.locator("#add").click();
  await expect(ui.getByRole("alert")).toContainText("营地");
  await ui.locator("#images button").click();
  await ui.getByRole("button",{name:"保存商品"}).click();
  await expect(ui.getByRole("table")).toContainText("PX5555");
  await ui.getByRole("tab",{name:"商品采集"}).click();
  await review.click();
  await expect(ui.locator("#images button")).toHaveAttribute("aria-pressed","false");
  await expect(standalone.locator("#jobs article")).toHaveCount(0);
});

test("微博商品独立窗口追加超话须沿用原编码", async () => {
  const standalone = await browser.newPage();
  await standalone.goto(extension + "/panel.html");
  await standalone.evaluate(async () => {
    const task = {goods:"900008",code:"YYW123",price:"3666",count:1,copy:"YYW123 ¥3666",facts:"王者荣耀"};
    await (globalThis as any).chrome.storage.local.set({jobs:[
      {...task,id:"one",url:"https://weibo.com/p/100808"+"b".repeat(32),status:"ready"},
    ]});
  });
  await expect(standalone.locator("#jobs article")).toHaveCount(1);
  await standalone.locator("#goods").fill("900008");
  await standalone.locator("#price").fill("3666");
  await standalone.locator("#facts").fill("王者荣耀");
  await standalone.locator("#copy").fill("YYW001 ¥3666 王者荣耀");
  await standalone.locator("#wangzhe").click();
  const {phone} = await screenshotSamples(standalone);
  await standalone.locator("#files").setInputFiles({name:"one.png",mimeType:"image/png",buffer: Buffer.from(phone,"base64")});
  await expect(standalone.locator("#images img")).toHaveCount(1);
  await standalone.locator("#add").click();
  await expect(standalone.getByRole("alert")).toContainText("YYW123");
  await expect(standalone.locator("#jobs article")).toHaveCount(1);
  await standalone.locator("#code").fill("YYW123");
  await standalone.locator("#copy").fill("YYW123 ¥3666 王者荣耀");
  await standalone.locator("#add").click();
  await expect(standalone.locator("#jobs article")).toHaveCount(2);
});

test("ERP 商品共享只上传白名单，新账号仍可读变价，已读不改本机采集与其他账号", async () => {
  const localPanel = await browser.newPage();
  await localPanel.goto(extension + "/panel.html");
  await localPanel.evaluate(async () => {
    const privateFields = { copy:"待发文案", facts:"隐私详情", url:"https://example.org/", title:"敏感标题" };
    await (globalThis as any).chrome.storage.local.set({
      collected: [{ goods:"822", syncedAt:208, warehouse:true, original:"499", cost:"430", discounted:true,
        priceAlert:{id:"local-only",changes:[]}, ...privateFields }],
      products: [{ goods:"822", code:"YYW002", updatedAt:300, privatePrice:"550", ...privateFields }],
    });
  });
  const ui = erp.frameLocator("#yyx-weibo-publisher iframe");
  const attach = async () => {
    await connect(local + workbench);
    await ui.getByRole("tab", { name:"商品管理" }).click();
    await erp.evaluate(() => {
      const frame = document.querySelector("iframe")!;
      const port = new MessageChannel();
      const requests: unknown[] = (window as any).requests = [];
      let read = false;
      port.port1.onmessage = ({data}) => {
        requests.push(data);
        if (data.method === "read") read = true;
        const shared = {goods:"901",capture:{syncedAt:500,shelfStatus:"已下架",original:"680"},
          priceAlert:read ? null : {id:"erp-v2",at:500,changes:[{label:"原价",before:"750",after:"680",delta:"-70.00"}]}};
        const result = data.method === "read" ? shared : {items:data.method === "sync" ? data.items : [shared]};
        port.port1.postMessage({id:data.id,result});
      };
      const url = new URL(frame.src);
      frame.contentWindow!.postMessage({type:"yyx:weibo:products",token:url.hash.slice(1)},url.origin,[port.port2]);
    });
    await expect(ui.locator("#productRows tr")).toHaveCount(2);
    await expect(ui.locator("#priceAlertCount")).toHaveText("1");
    await expect(ui.locator("#productRows tr").filter({hasText:"901"})).toContainText("仅共享");
  };
  await attach();
  const requests = () => erp.evaluate(() => (window as any).requests);
  await expect.poll(async () => (await requests()).find((req:any)=>req.method==="sync")?.items).toEqual([
    {goods:"822",capture:{syncedAt:208,original:"499",cost:"430"},product:{updatedAt:300,code:"YYW002",privatePrice:"550"}},
  ]);
  await ui.getByRole("button",{name:"标为已读"}).click();
  await expect(ui.locator("#priceAlertCount")).toHaveText("0");
  expect((await requests()).filter((req:any)=>req.method==="read")).toEqual([
    {id:expect.any(Number),method:"read",goods:"901",alertId:"erp-v2"},
  ]);
  await attach();
  const stored = await localPanel.evaluate(() => (globalThis as any).chrome.storage.local.get(["collected","products","jobs"]));
  expect(stored.collected).toHaveLength(1);
  expect(stored.collected[0].priceAlert.id).toBe("local-only");
  expect(stored.products).toHaveLength(1);
  expect(stored.jobs || []).toHaveLength(0);
});

test("ERP 商品共享打开最新档案，另一台修改后阻止覆盖且保留当前草稿", async () => {
  const localPanel = await browser.newPage();
  await localPanel.goto(extension + "/panel.html");
  await localPanel.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.set({
      products:[{goods:"723",code:"YYW003",price:"808",peer:"旧档案",updatedAt:2,count:0,revision:"local"}],
      "productImages:723":{images:[]},
    });
  });
  await connect(local + workbench);
  const ui = erp.frameLocator("#yyx-weibo-publisher iframe");
  await ui.getByRole("tab",{name:"商品管理"}).click();
  await erp.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const port = new MessageChannel();
    (window as any).version = 3;
    port.port1.onmessage = ({data}) => {
      const updatedAt = (window as any).version;
      const items = [{goods:"723",product:{code:"YYW003",price:updatedAt===3?"909":"989",updatedAt}}];
      port.port1.postMessage({id:data.id,result:{items}});
    };
    const url = new URL(frame.src);
    frame.contentWindow!.postMessage({type:"yyx:weibo:products",token:url.hash.slice(1)},url.origin,[port.port2]);
  });
  await expect(ui.locator("#productSharedState")).toContainText("ERP 已同步");
  await expect(ui.locator("#productRows")).not.toContainText("旧档案");
  await ui.getByRole("button",{name:"编辑",exact:true}).click();
  await expect(ui.locator("#price")).toHaveValue("909");
  await expect(ui.locator("#peer")).toHaveValue("");
  await ui.locator("#privatePrice").fill("1001");
  await erp.evaluate(() => { (window as any).version = 4; });
  await ui.locator("#saveProduct").click();
  await expect(ui.locator("#notice")).toContainText("共享商品已更新");
  await expect(ui.locator("#privatePrice")).toHaveValue("1001");
  expect(await localPanel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("products")).products[0].price)).toBe("808");
});
