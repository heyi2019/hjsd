import { screenshotSamples } from "../support/weibo-screenshots";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";

import { registerWeiboFixture } from "../support/weibo-fixture";
const fixture = registerWeiboFixture();
const origin = "https://kejinlianmeng.com";
let png: string;
let browser: BrowserContext;
let panel: Page;
let contacted: string[];
let events: string[];
let loggedIn: boolean;

const merchant = `<meta charset="utf-8"><div class="el-table">
  <table><thead><tr><th>商品编号</th><th>游戏名称</th><th>账号描述</th><th>成交价</th><th>状态</th><th>登录密码</th></tr></thead></table>
  <table><tbody>
    <tr><td>30619524</td><td>王者荣耀</td><td>苹果区</td><td>3460</td><td>已上架</td><td>DO_NOT_COLLECT</td></tr>
    <tr><td>30619525</td><td>王者荣耀</td><td>其他</td><td>2300</td><td>已售出</td><td>secret</td></tr>
  </tbody></table></div>
  <button class="btn-next" onclick="this.disabled=true;document.querySelector('tbody').innerHTML+='<tr><td>30619526</td><td>王者荣耀</td><td>安卓</td><td>1000</td><td>已上架</td><td>secret</td></tr>'">下一页</button>`;
const login = `<meta charset="utf-8"><form>
  <div class="el-form-item">手机号<input type="number"><button type="button" onclick="report('sms:'+document.querySelector('input').value);this.disabled=true;this.innerText='59秒'">发送验证码</button></div>
  <div class="el-form-item">验证码<input type="number"></div>
  <div class="Login__protocol"><div class="img-check normal" onclick="this.className='img-check checked'"></div>我已阅读并同意氪金联盟《用户入驻协议》和《隐私政策条款》</div>
  <button type="button" onclick="if(document.querySelector('.checked') && document.querySelectorAll('input')[1].value==='638905'){report('login').then(()=>location.href='/panel/')}">登录</button></form>`;

test.beforeEach(async () => {
  const folder = fixture();
  events = [];
  contacted = [];
  loggedIn = true;
  browser = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  });
  await browser.exposeFunction("report", (name: string) => {
    events.push(name);
    if (name === "login") loggedIn = true;
  });
  await browser.route(/^https?:/, route => {
    const url = new URL(route.request().url());
    contacted.push(url.host);
    const html = (body: string) => route.fulfill({contentType:"text/html",body});
    if (url.origin === origin && url.pathname === "/u/login") return html(login);
    if (url.origin === origin && url.pathname === "/panel/")
      return loggedIn ? html(merchant) : route.fulfill({status:302,headers:{location:origin+"/u/login"}});
    if (url.origin === "https://yxjyzh.com") return html(`<meta charset="utf-8">
      <p class="goods-desc"><em></em></p><div class="goods-status"><span>已上架</span></div>
      <div class="van-text-ellipsis">公开资料<span class="van-text-ellipsis__action" onclick="this.outerHTML='完整描述'">展开</span></div>
      <button role="tab" onclick="document.querySelector('[role=tabpanel]').hidden=false">游戏截图</button>
      <div role="tabpanel" hidden><img alt="大图" class="large" src="https://file.kejinlianmeng.com/facades/goods/photo.png"></div>
      <script>document.querySelector("em").innerText = '商品编号 : '+new URLSearchParams(location.hash.split('?')[1]).get('goods_id')</script>`);
    if (url.host === "file.kejinlianmeng.com") return route.fulfill({contentType:"image/png",body:Buffer.from(png,"base64")});
    return route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
  panel = await browser.newPage();
  await panel.goto(new URL("panel.html",worker.url()).href);
  png = (await screenshotSamples(panel)).phone;
});

test.afterEach(async () => { await browser?.close(); });

test("氪金联盟前端短信登录须自主勾选协议，验证码不进入本地存储", async () => {
  loggedIn = false;
  await panel.getByText("氪金联盟登录", {exact:true}).click({timeout:3500});
  await panel.locator("#phone").fill("13900000000");
  await panel.locator("#sms").click();
  await expect(panel.getByRole("alert")).toContainText("已点击官网发送验证码");
  await expect.poll(() => events).toEqual(["sms:13900000000"]);
  await panel.locator("#otp").fill("638905");
  await panel.locator("#signin").click();
  await expect(panel.getByRole("alert")).toContainText("协议");
  expect(events).toHaveLength(1);
  await panel.locator("#agree").check();
  await panel.locator("#signin").click();
  await expect.poll(() => events).toEqual(["sms:13900000000","login"]);
  await expect(panel.locator("#otp")).toHaveValue("");
  await expect(panel.locator("#phone")).toHaveValue("");
  const saved = await panel.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  expect(JSON.stringify(saved)).not.toMatch(/13900000000|638905/);
  expect(contacted.every(host => host === "kejinlianmeng.com")).toBeTruthy();
});

test("氪金联盟后台批量翻页去重，采集在售图文并隔离成本及登录信息", async ({}, info) => {
  const tab = await browser.newPage();
  await tab.goto(origin+"/panel/");
  await panel.locator("#pages").fill("2",{timeout:3500});
  await panel.locator("#collect").click();
  await expect(panel.locator("[data-collected]")).toHaveCount(2,{timeout:18000});
  await expect(panel.getByRole("alert")).toContainText("新增 2");
  await panel.reload();
  await expect(panel.locator("[data-collected]")).toHaveCount(2);
  await panel.locator("[data-collected]").first().getByRole("button",{name:"载入审核"}).click();
  await expect(panel.locator("#goods")).toHaveValue("30619524");
  await expect(panel.locator("#facts")).toHaveValue(/公开资料完整描述/);
  await expect(panel.locator("#images img")).toHaveCount(1);
  await expect(panel.locator("#price")).toHaveValue("");
  await panel.locator("#wangzhe").click();
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#notice")).toContainText("入队 0 条");
  await expect(panel.locator("[data-collected]").first()).toContainText("折后提货价");
  await expect(panel.locator("#jobs article")).toHaveCount(0);
  await expect(panel.locator("#publish")).toBeDisabled();
  await panel.locator("#collect").click();
  await expect(panel.getByRole("alert")).toContainText("新增 0");
  await expect(panel.locator("[data-collected]")).toHaveCount(2);
  const saved = await panel.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  expect(JSON.stringify(saved)).not.toMatch(/DO_NOT_COLLECT|30619525|secret/);
  expect(contacted).not.toContain("weibo.com");
  for (const width of [1440,961,960,720,641,640,480,360]) {
    await panel.setViewportSize({width,height:900});
    expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width === 1440 || width === 360) await panel.screenshot({path: info.outputPath(width+".png"),fullPage:true});
  }
});

async function collectWarehouse(count: number, photos: string[] = [], batch=false) {
  const list = "/account/recycle_warehouse/index/kr";
  const detail = "/account/recycle_warehouse/kr_detail/";
  await browser.route(origin+"/**", route => {
    const url = new URL(route.request().url());
    const html = (body: string) => route.fulfill({contentType:"text/html",body:'<meta charset="utf-8">'+body});
    if (url.pathname === "/panel") return html(`<iframe src="${list}?game_id=1"></iframe>`);
    if (url.pathname === list) {
      const first = !url.searchParams.has("page");
      const id = first ? "31326891" : "31326892";
      return html(`<table class="layui-table"><thead><tr><th>商品编号</th><th>游戏</th><th>标题</th><th>营地ID</th>
        <th>卖家原价</th><th>折扣</th><th>商户提货价(折扣后)</th><th>选号网展示价(原价溢价后)</th><th>操作</th></tr></thead>
        <tbody><tr><td>${id}</td><td>王者荣耀/苹果QQ/默认服</td><td><a title="完整皮肤描述" href="${detail+id}">简略</a></td>
        <td>442818639</td><td>1588.00</td><td>85%</td><td>1350</td><td>1684 <button onclick="report('edit')">修改</button></td>
        <td><button onclick="report('buy')">资金担保交易</button></td></tr></tbody></table>
        ${first ? '<a class="layui-laypage-next" href="?game_id=1&page=2">»</a>' : ''}`);
    }
    if (url.pathname.startsWith(detail)) return html(`<table>
      <tr><td>王者营地数字ID</td><td>${url.pathname.endsWith("1") ? "442818639" : "12345"}</td></tr>
      <tr><td>氪金联盟首图</td><td><img src="https://file.kejinlianmeng.com/cover.png"></td></tr>
      <tr><td>游戏截图</td><td>${Array.from({length:count},(_,i)=>'<img src="https://file.hswlkj.com/'+i+'.png">').join("")}</td></tr>
      <tr><td>游戏内个人主页截图</td><td><img src="https://file.kejinlianmeng.com/private.png"></td></tr></table>`);
    return route.abort();
  });
  await browser.route("https://file.hswlkj.com/**",route=>{
    const index = Number(new URL(route.request().url()).pathname.slice(1,-4));
    return route.fulfill({contentType:"image/png",body:Buffer.from(photos[index] || png,"base64")});
  });
  const tab = await browser.newPage();
  await tab.goto(origin+"/panel");
  await panel.locator("#pages").fill("2",{timeout:3500});
  await panel.locator(batch?"#batch":"#collect").click({timeout:3000});
  const rows = panel.locator("[data-collected]");
  await expect(rows).toHaveCount(2,{timeout:18000});
  await expect(rows.first()).toContainText(/31326891.*442818639.*1588.00.*1350.*1684/);
  await expect(rows.last()).toContainText("营地 ID 不一致");
  return rows.first();
}

async function verifyWarehouse(count: number) {
  const first = await collectWarehouse(count);
  await first.getByText("载入审核").click();
  await expect(panel.locator("#facts")).toHaveValue(/完整皮肤描述/);
  await expect(panel.locator("#facts")).not.toHaveValue(/442818639|1588|1350|1684/);
  await expect(panel.locator("#price")).toHaveValue("1485.00");
  await expect(panel.locator("#count")).toHaveText("已选 1 / 1");
  await expect(panel.locator("#notice")).toContainText(count+" 张");
  if (count===21) {
    const bottomRight = await panel.locator("#images img").evaluate(async (img:HTMLImageElement) => {
      await img.decode();
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img,0,0,c.width,c.height);
      return Array.from(ctx.getImageData(172,144,1,1).data);
    });
    // 奇数张第一张通栏，末行右侧也应有蓝色游戏画面。
    expect(bottomRight[2]-bottomRight[0]).toBeGreaterThan(25);
  }
  await panel.locator("#restore").click();
  await expect(panel.locator("#images img")).toHaveCount(count);
  await expect(panel.locator("#count")).toHaveText("已选 "+Math.min(count,20)+" / "+count);
  expect(events).toEqual([]);
  expect(contacted).not.toContain("yxjyzh.com");
}

test("号库提号按真实 iframe 翻页，只采集匹配商品的游戏截图并区分营地 ID 和三种价格", async () => {
  await verifyWarehouse(21);
});

test("氪金联盟商品只有两张截图时也自动拼图，保留两张原图", async () => {
  await verifyWarehouse(2);
});

test("氪金联盟商品正好20张时自动拼图，防止跨商品混图", async () => {
  await verifyWarehouse(20);
});

test("微博铺货自动过滤同尺寸展示封面和竖版图鉴，只将手机截图按原顺序拼成一张", async () => {
  const {phone,cover,poster,wide} = await screenshotSamples(panel);
  const row = await collectWarehouse(4,[phone,cover,wide,poster]);
  await expect(row).toContainText("过滤 2 张",{timeout:2000});
  const saved = await panel.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  expect(Object.keys(saved).filter(k=>k.startsWith("shot:"))).toHaveLength(2);
  expect(JSON.stringify(saved)).not.toContain(cover);
  expect(JSON.stringify(saved)).not.toContain(poster);
  await row.getByText("载入审核").click();
  await expect(panel.locator("#count")).toHaveText("已选 1 / 1");
  await expect(panel.locator("#notice")).toContainText("2 张截图拼成一张");
  await panel.locator("#restore").click();
  expect(await panel.locator("#images img").evaluateAll(images=>images.map(i=>i.getAttribute("src")!.split(",")[1]))).toEqual([phone,wide]);
});

test("微博铺货只有展示图时提示无手机截图且禁止回退到展示图", async () => {
  const {cover,poster} = await screenshotSamples(panel);
  const row = await collectWarehouse(2,[cover,poster]);
  await expect(row).toContainText("未识别到游戏截图",{timeout:2000});
  await expect(row.getByText("载入审核")).toHaveCount(0);
  await expect(row.getByText("下载原图")).toHaveCount(0);
  await expect(row.getByText("重试")).toBeVisible();
});

test("微博铺货混排手机和模拟器截图时过滤带边框的系统封面，按原顺序合并并保留原图", async () => {
  const {phone,cover,emulator,framedCover} = await screenshotSamples(panel);
  const row = await collectWarehouse(4,[framedCover,emulator,cover,phone]);
  await expect(row).toContainText("过滤 2 张",{timeout:2000});
  await row.getByText("载入审核").click();
  await expect(panel.locator("#notice")).toContainText("2 张截图拼成一张");
  await expect(panel.locator("#images img")).toHaveCount(1);
  await panel.locator("#restore").click();
  const restored = await panel.locator("#images img").evaluateAll(images=>images.map(i=>i.getAttribute("src")!.split(",")[1]));
  expect(restored).toEqual([emulator,phone]);
});

test("微博铺货采集并入队按折后提货价加价，过滤展示图并跳过营地不符的商品", async () => {
  await panel.locator("#wangzhe").click();
  const {phone,wide,cover}=await screenshotSamples(panel);
  await collectWarehouse(3,[phone,cover,wide],true);
  await expect(panel.locator("#notice")).toContainText("入队 1 条");
  const saved=await panel.evaluate(async ()=>(globalThis as any).chrome.storage.local.get(null));
  expect(saved.jobs).toHaveLength(1);
  const [job]=saved.jobs;
  expect(job).toMatchObject({goods:"31326891",price:"1485.00",code:"YYW001",status:"ready",count:1,sync:false});
  expect(job.copy).toContain("完整皮肤描述");
  expect(job.copy).not.toMatch(/1350|1588|1684|442818639|31326891|商品编号/);
  expect(saved[job.batch][0]).toMatch(/^data:image\/jpeg;/);
  await expect(panel.locator("#code")).toHaveValue("YYW002");
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#jobs article")).toHaveCount(1);
  expect(events).toEqual([]);
  expect(contacted).not.toContain("weibo.com");
});

test("微博铺货批量整理已采集账号按分四舍五入，失败隔离且不覆盖旧草稿或重复入队", async () => {
  const title="【店长精选·无二次】YXw76297-苹果Q-131英雄-383皮肤-16王者印记【贵族10】【2典藏·2无双·2星传说·43传说·4天幕】\n【英雄全皮】：大乔全皮，金蝉全皮\n【荣耀典藏】：小乔-天鹅之梦，貂蝉-幻阙歌\n【无双皮肤】：瑶-真我赫兹，妲己-青丘九尾\n【星元皮肤】：瑶-时之愿境，孙尚香-未来机甲\n【传说皮肤】：海月-金乌负日，亚连-落雪白狼";
  await panel.evaluate(async ({title,png})=>{
    const data:Record<string,unknown>={};
    data.collected=["2708","","10.05","0","88","99"].map((cost,i)=>{
      const goods=String(31335705+i);
      data["shot:"+goods+":0"]="data:image/png;base64,"+png;
      const facts=i===4?"苹果QQ 账号密码：private":i===0?title:"安卓QQ 101皮肤";
      return {goods,game:"王者荣耀/苹果QQ/默认服",cost,discounted:true,warehouse:true,count:1,total:i===5?2:1,
        filtered:0,title:facts,facts,original:"3077",display:"3262",camp:"1849836130"};
    });
    await (globalThis as any).chrome.storage.local.set(data);
  },{title,png});
  await panel.locator("#wangzhe").click();
  await panel.locator("#facts").fill("未保存草稿");
  await panel.locator("#prepareExisting").click({timeout:2500});
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  await expect(panel.locator("#facts")).toHaveValue("未保存草稿");
  const copies=await panel.locator("#jobs pre").allTextContents();
  expect(copies[0]).toMatch(/¥2978.80.*YYW001[\s\S]*2典藏 2无双 43传说｜131英雄 383皮肤/);
  expect(copies[0]).toMatch(/天鹅之梦（小乔）[\s\S]*真我赫兹（瑶）[\s\S]*传说43（部分展示）/);
  expect(copies.join("")).not.toMatch(/YXw76297|1849836130|3077|3262|店长精选|private/);
  expect(copies[1]).toMatch(/¥11.06.*YYW002/);
  await expect(panel.locator('[data-collected="31335706"]')).toContainText("折后提货价");
  await expect(panel.locator('[data-collected="31335710"]')).toContainText("截图");
  await panel.reload();
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#notice")).toContainText("入队 0 条");
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  expect(contacted).not.toContain("weibo.com");
  expect(contacted).not.toContain("api.deepseek.com");
});

test("微博铺货自定加价比例重开后沿用，拒绝负加价", async () => {
  await panel.locator("#markup").fill("12.50",{timeout:2000});
  await panel.locator("#wangzhe").click();
  await collectWarehouse(1);
  await panel.reload();
  await expect(panel.locator("#markup")).toHaveValue("12.50");
  await panel.locator("[data-collected]").first().getByText("载入审核").click();
  await expect(panel.locator("#price")).toHaveValue("1518.75");
  await panel.locator("#markup").fill("-50");
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#notice")).toContainText("加价");
  await expect(panel.locator("#jobs article")).toHaveCount(0);
});

test("微博铺货识别蓝色发光边框展示图并保留同尺寸蓝色游戏画面", async () => {
  const {phone,blueCover,blueGame,emulator}=await screenshotSamples(panel);
  const row=await collectWarehouse(4,[phone,blueCover,blueGame,emulator]);
  await expect(row).toContainText("游戏截图 3 张",{timeout:2000});
  const saved=await panel.evaluate(async ()=>(globalThis as any).chrome.storage.local.get(null));
  expect([0,1,2].map(i=>saved["shot:31326891:"+i].split(",")[1])).toEqual([phone,blueGame,emulator]);
});

test("微博定价保留旧百分比，按分四舍五入且固定加价不使用缺失或非折后价格", async () => {
  const result = await panel.evaluate(async () => {
    const { salePrice } = await import(new URL("./batchListing.js",location.href).href);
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

test("微博定价仅接受一到十二个合法档位，未识别的规则不会退回默认比例", async () => {
  const results = await panel.evaluate(async () => {
    const { checkMarkup, salePrice } = await import(new URL("./batchListing.js",location.href).href);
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

test("微博定价固定加价重开后沿用，载入审核和批量入队金额相同", async () => {
  await panel.locator("#priceMode").selectOption("fixed");
  await panel.locator("#fixedMarkup").fill("100.25");
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText(/已保存|保存成功/);
  await panel.reload();
  await expect(panel.locator("#priceMode")).toHaveValue("fixed");
  await expect(panel.locator("#fixedMarkup")).toHaveValue("100.25");
  const row = await collectWarehouse(1);
  await row.getByText("载入审核").click();
  await expect(panel.locator("#price")).toHaveValue("1450.25");
  await panel.locator("#wangzhe").click();
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#jobs article")).toHaveCount(1);
  await expect(panel.locator("#jobs pre")).toContainText("¥1450.25");
  await expect(panel.locator("#jobs pre")).not.toContainText(/1350|1588|1684/);
  expect(contacted).not.toContain("weibo.com");
});

test("微博定价分段按折后提货价选档，起点当分切换，重开不改变档位", async () => {
  await panel.locator("#priceMode").selectOption("tiers");
  await panel.locator("#priceTiers").fill("0 15\n5000 8\n5000.02 6.25");
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText(/已保存|保存成功/);
  await panel.reload();
  await expect(panel.locator("#priceMode")).toHaveValue("tiers");
  await expect(panel.locator("#priceTiers")).toHaveValue("0 15\n5000 8\n5000.02 6.25");
  await panel.evaluate(async png => {
    const data:Record<string,unknown> = {};
    data.collected = ["4999.99","5000","5000.01","5000.02"].map((cost,i) => {
      const goods = String(31338010 + i);
      data["shot:"+goods+":0"] = "data:image/png;base64,"+png;
      return { goods, cost, warehouse:true, discounted:true, original:"6130", display:"6850",
        count:1, total:1, filtered:0, facts:"王者荣耀 安卓QQ 101皮肤" };
    });
    await (globalThis as any).chrome.storage.local.set(data);
  },png);
  await panel.locator('[data-collected="31338011"]').getByText("载入审核").click();
  await expect(panel.locator("#price")).toHaveValue("5400.00");
  await panel.locator("#wangzhe").click();
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#jobs article")).toHaveCount(4);
  expect(await panel.locator("#jobs pre").allTextContents()).toEqual([
    expect.stringContaining("¥5749.99"),expect.stringContaining("¥5400.00"),
    expect.stringContaining("¥5400.01"),expect.stringContaining("¥5312.52"),
  ]);
  expect(contacted).not.toContain("weibo.com");
});

test("微博定价拒绝错误档位、负加价和过多小数，不覆盖上次保存的有效配置", async () => {
  const mode = panel.locator("#priceMode");
  const tiers = panel.locator("#priceTiers");
  const save = panel.locator("#saveCollection");
  await mode.selectOption("tiers");
  await tiers.fill("0 0\n1000.50 8.50");
  await save.click();
  await expect(panel.locator("#notice")).toContainText(/已保存|保存成功/);
  for (const invalid of ["1 10","0 10\n100 5\n100.00 7","0 9\n50 4\n20 7",
    "0 10\n8.001 6","0 -1","0 3.456",Array.from({length:13},(_,i)=>i+" 1").join("\n")]) {
    await tiers.fill(invalid);
    await save.click();
    await expect(panel.locator("#notice")).toContainText(/起点|分段|档位|加价比例/);
  }
  await mode.selectOption("fixed");
  await panel.locator("#fixedMarkup").fill("-0.01");
  await save.click();
  await expect(panel.locator("#notice")).toContainText("固定加价");
  await panel.reload();
  await expect(mode).toHaveValue("tiers");
  await expect(tiers).toHaveValue("0 0\n1000.50 8.50");
  await expect(panel.locator("#jobs article")).toHaveCount(0);
});

async function filteredWarehouse() {
  const details: string[] = [];
  const requests: string[] = [];
  const list = "/account/recycle_warehouse/index/kr";
  const detail = "/account/recycle_warehouse/kr_detail/";
  const fresh = new Date(Date.now()+8*3600000-600000).toISOString().slice(0,19).replace("T"," ");
  const rows = [
    ["910001","苹果QQ","1999.99",fresh],
    ["910002","苹果QQ","2000",fresh],
    ["910003","安卓微信","2150",fresh],
    ["910004","苹果QQ","2300.01",fresh],
    ["910005","苹果QQ","2300.00",""],
    ["910006","苹果QQ","2200.00","2020-01-01 09:00:00"],
    ["910007","苹果QQ","2100",""],
    ["910008","苹果QQ","",fresh],
  ];
  await browser.route(origin+"/**", route => {
    const url = new URL(route.request().url());
    const html = (body:string) => route.fulfill({contentType:"text/html",body:'<meta charset="utf-8">'+body});
    if (url.pathname === "/panel") return html('<iframe src="'+list+'?game_id=1&amp;page=2"></iframe>');
    if (url.pathname === list) {
      requests.push(url.search);
      return html('<table><thead><tr><th>商品编号</th><th>游戏</th><th>标题</th><th>卖家原价</th><th>商户提货价(折扣后)</th><th>上架时间</th><th>更新时间</th></tr></thead><tbody>'+
        rows.map(([id,system,cost,time])=>'<tr><td>'+id+'</td><td>王者荣耀/'+system+'/默认服</td><td><a href="'+detail+id+'">苹果QQ 400皮肤</a></td><td>¥2,399.80</td><td>'+cost+'</td><td>'+time+'</td><td>'+fresh+'</td></tr>').join("")+'</tbody></table>');
    }
    if (url.pathname.startsWith(detail)) {
      const id = url.pathname.slice(detail.length);
      details.push(id);
      return html('<table><tr><td>上架时间</td><td>'+(id==="910005"?fresh:"")+'</td></tr><tr><td>游戏截图</td><td><img src="https://file.kejinlianmeng.com/shot.png"></td></tr></table>');
    }
    return route.abort();
  });
  const tab = await browser.newPage();
  await tab.goto(origin+"/panel");
  return {details,requests};
}

async function fillCollectionFilters() {
  await expect(panel.locator("#minCost")).toBeVisible({timeout:2000});
  await panel.locator("#minCost").fill("2000");
  await panel.locator("#maxCost").fill("2300.00");
  await panel.locator("#collectSystem").selectOption("iq");
  await panel.locator("#listedWithin").selectOption("24");
}

test("氪金采集按折后价含边界、系统和上架时间筛选，缺失时间跳过且不把更新当上架",async()=>{
  const {details}=await filteredWarehouse();
  await fillCollectionFilters();
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("已保存");
  await panel.reload();
  await expect(panel.locator("#minCost")).toHaveValue("2000");
  await expect(panel.locator("#listedWithin")).toHaveValue("24");
  await panel.locator("#collect").click();
  await expect(panel.locator("#notice")).toContainText("新增 2",{timeout:15000});
  await expect(panel.locator("#notice")).toContainText("上架时间不明 1");
  await expect(panel.locator("[data-collected]")).toHaveCount(2);
  expect(details).toEqual(["910002","910005","910007"]);
  await expect(panel.locator('[data-collected="910005"]')).toContainText("上架");
  await panel.locator("#maxCost").fill("2050");
  await panel.locator("#wangzhe").click();
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#jobs article")).toHaveCount(1);
  const jobs=await panel.evaluate(async()=> (await (globalThis as any).chrome.storage.local.get("jobs")).jobs);
  expect(jobs[0]).toMatchObject({goods:"910002",price:"2200.00",sync:false});
  expect(contacted).not.toContain("weibo.com");
});

test("氪金采集错误价格、反向时间段和无效每日时刻不保存也不发起采集",async()=>{
  await fillCollectionFilters();
  await panel.locator("#minCost").fill("2300.01");
  await panel.locator("#collect").click();
  await expect(panel.locator("#notice")).toContainText("最低");
  await panel.locator("#minCost").fill("0");
  await panel.locator("#listedWithin").selectOption("custom");
  await panel.locator("#listedFrom").fill("2026-12-11T12:00");
  await panel.locator("#listedUntil").fill("2026-12-10T12:00");
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("开始");
  await panel.locator("#listedWithin").selectOption("all");
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("07:00,24:30");
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("时间");
  await panel.locator("#collectionTimes").fill("07:00 09:30");
  panel.once("dialog", dialog=>dialog.dismiss());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("取消");
  expect(await panel.evaluate(async()=> (await (globalThis as any).chrome.alarms.getAll()).length)).toBe(0);
  expect(contacted).toEqual([]);
});

async function triggerCollectionAlarm(lateBy=1000) {
  return panel.evaluate(async delay=>{
    const api=(globalThis as any).chrome;
    const {collectionPlan:plan}=await api.storage.local.get("collectionPlan");
    await api.alarms.clear("weibo-collect:"+plan.id+":"+plan.next);
    plan.next=Date.now()-delay;
    const name="weibo-collect:"+plan.id+":"+plan.next;
    await api.storage.local.set({collectionPlan:plan});
    await api.alarms.create(name,{when:Date.now()+300});
    return name;
  },lateBy);
}

async function openCollectionErp() {
  const page=await browser.newPage();
  await page.route("http://127.0.0.1:5188/**", route=>route.fulfill({contentType:"text/html",
    body:'<meta charset="utf-8"><style>iframe{width:100%;height:640px}</style><div id="yyx-weibo-publisher"></div>'}));
  await page.goto("http://127.0.0.1:5188/#/workbench/weibo");
  await page.evaluate(()=>window.dispatchEvent(new Event("yyx:weibo:connect")));
  const ui=page.frameLocator("iframe");
  await expect(ui.locator("#minCost")).toBeVisible({timeout:3000});
  return ui;
}

test("氪金每日定时只采集，从号库筛选首页刷新去重，跨窗口可关闭且不入队不发布",async()=>{
  const {requests}=await filteredWarehouse();
  await fillCollectionFilters();
  await expect(panel.locator("#autoCollect")).not.toBeChecked();
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("21:00，09:00 15:00 09:00");
  panel.once("dialog",dialog=>dialog.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  const initial=await panel.evaluate(async()=> (await (globalThis as any).chrome.storage.local.get("collectionPlan")).collectionPlan);
  expect(initial.times).toEqual(["09:00","15:00","21:00"]);
  expect(initial.next).toBeGreaterThan(Date.now());
  const other=await browser.newPage();
  await other.goto(panel.url());
  await expect(other.locator("#autoCollect")).toBeChecked();
  const ui=await openCollectionErp();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  await expect(ui.locator("#productRows tr")).toHaveCount(0);
  await triggerCollectionAlarm();
  await expect(other.locator("#collectionReport")).toContainText("新增 2",{timeout:16000});
  await expect(ui.locator("#productRows tr")).toHaveCount(2);
  await expect(ui.locator("#productRows tr")).toHaveText([/910002.*已采集/,/910005.*已采集/]);
  await expect(ui.locator("#queueCount")).toHaveText("0");
  expect(requests.length).toBeGreaterThan(1);
  const url=new URL("https://kejinlianmeng.com/"+requests.at(-1));
  expect(url.searchParams.get("page") || "1").toBe("1");
  expect(url.searchParams.get("game_id")).toBe("1");
  const state=await panel.evaluate(async()=> (globalThis as any).chrome.storage.local.get(["jobs","collected","collectionPlan"]));
  expect(state.collected.map((r:any)=>r.goods)).toEqual(["910002","910005"]);
  expect(state.jobs||[]).toEqual([]);
  expect(state.collectionPlan.next).toBeGreaterThan(Date.now());
  await triggerCollectionAlarm();
  await expect(other.locator("#collectionReport")).toContainText("重复跳过 2",{timeout:15000});
  await expect(ui.locator("#productRows tr")).toHaveCount(2);
  await triggerCollectionAlarm(180000);
  await expect(other.locator("#collectionReport")).toContainText("错过");
  await other.locator("#disableCollection").click();
  await expect(panel.locator("#autoCollect")).not.toBeChecked();
  await expect.poll(()=>panel.evaluate(async()=> (await (globalThis as any).chrome.alarms.getAll()).length)).toBe(0);
  expect(contacted).not.toContain("weibo.com");
  expect(contacted).not.toContain("api.deepseek.com");
});

test("ERP 只采集后直接展示商品列表和折后提货价、上架及采集时间，无需入队",async()=>{
  await filteredWarehouse();
  const ui=await openCollectionErp();
  await ui.locator("#minCost").fill("2000");
  await ui.locator("#maxCost").fill("2000");
  await expect(ui.locator("#minCost")).toHaveValue("2000");
  await expect(ui.locator("#maxCost")).toHaveValue("2000");
  await ui.locator("#collect").click();
  await expect(ui.locator("#notice")).toContainText("采集结束 · 新增 1",{timeout:10000});
  await expect(ui.locator("#productCount")).toHaveText("1");
  await ui.getByRole("button",{name:"查看商品列表"}).click();
  const table=ui.getByRole("table",{name:"商品管理"});
  for (const name of ["原价","挂售价","最新价格","上架时间","采集时间"]) {
    await expect(table.getByRole("columnheader",{name})).toBeVisible();
  }
  const row=table.locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("910002");
  await expect(row).toContainText("已采集");
  await expect(row.locator("td.amount")).toHaveText(["2000","2399.80","—"]);
  await expect(row).toContainText(/\d{4}-\d{2}-\d{2}.*\d{4}-\d{2}-\d{2}/);
  await expect(ui.locator("#queueCount")).toHaveText("0");
  await row.getByRole("button",{name:"编辑"}).click();
  await expect(ui.locator("#price")).toHaveValue("2200.00");
  await expect(ui.getByLabel("原价（元）")).toHaveValue("2399.80");
  await expect(ui.getByLabel("挂售价（元）")).toHaveValue("");
  await expect(ui.locator("#images img")).toHaveCount(1);
  expect(contacted).not.toContain("weibo.com");
});

test("氪金自定义上架时段按北京时间包含结束分钟，价格精确到分，拒绝错日和非折后价",async()=>{
  const result=await panel.evaluate(async()=>{
    const moduleUrl="./collectionFilters.js";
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

test("氪金采集遇到发布预约或多个后台安全跳过，关闭计划不影响发布闹钟",async()=>{
  const {requests}=await filteredWarehouse();
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("09:05");
  panel.once("dialog",d=>d.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  await panel.evaluate(async()=>{
    const api=(globalThis as any).chrome;
    await api.storage.session.set({weiboSchedule:{when:Date.now()+3600000,ids:["confirmed"],uid:"user",id:"existing"}});
  });
  await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("发布预约");
  await panel.evaluate(async()=> (globalThis as any).chrome.storage.session.remove("weiboSchedule"));
  const page=await browser.newPage();
  await page.goto(origin+"/panel");
  await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("唯一");
  expect(requests).toHaveLength(2);
  await panel.evaluate(async()=> (globalThis as any).chrome.alarms.create("weibo-publish:existing",{when:Date.now()+3600000}));
  await panel.locator("#disableCollection").click();
  await expect(panel.locator("#autoCollect")).not.toBeChecked();
  const state=await panel.evaluate(async()=>{
    const api=(globalThis as any).chrome;
    return [(await api.alarms.getAll()).map((alarm:any)=>alarm.name),await api.storage.local.get(["jobs","collected"])];
  });
  expect(state).toEqual([["weibo-publish:existing"],{}]);
  expect(contacted).not.toContain("weibo.com");
});

test("氪金取消自动采集不改变已保存的加价比例，跨窗口保留正在编辑的条件",async()=>{
  await panel.locator("#markup").fill("12.55");
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("已保存");
  const other=await browser.newPage();
  await other.goto(panel.url());
  await expect(other.locator("#markup")).toHaveValue("12.55");
  await other.locator("#minCost").fill("600");
  await panel.locator("#markup").fill("88");
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("09:05");
  panel.once("dialog",d=>d.dismiss());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#notice")).toContainText("已取消");
  await expect(panel.locator("#autoCollect")).not.toBeChecked();
  await panel.reload();
  await expect(panel.locator("#markup")).toHaveValue("12.55");
  await expect(other.locator("#markup")).toHaveValue("12.55");
  await expect(other.locator("#minCost")).toHaveValue("600");
  await panel.locator("#markup").fill("3");
  await panel.locator("#saveCollection").click();
  await expect(other.locator("#notice")).toContainText("其他窗口");
  await expect(other.locator("#minCost")).toHaveValue("600");
  await expect(other.locator("#markup")).toHaveValue("12.55");
  await other.locator("#saveCollection").click();
  await expect(other.locator("#notice")).toContainText("刷新");
});

test("氪金自动采集跨浏览器会话不补采，重复唤醒及过期后台任务不能运行",async()=>{
  const {requests}=await filteredWarehouse();
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("07:00");
  panel.once("dialog",d=>d.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  await panel.evaluate(async()=> (globalThis as any).chrome.storage.session.clear());
  const name=await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("不补采");
  const result=await panel.evaluate(async name=>{
    const api=(globalThis as any).chrome;
    const {wakeCollection,claimCollection}=await import(new URL("./collectionSchedule.js",location.href).href);
    await wakeCollection({name});
    const {collectionPlan}=await api.storage.local.get("collectionPlan");
    return [collectionPlan.next>Date.now(),(await api.alarms.getAll()).length,!!await claimCollection("expired")];
  },name);
  expect(result).toEqual([true,1,false]);
  expect(requests).toHaveLength(1);
  expect(contacted).not.toContain("weibo.com");
});

test("氪金自动采集下载中关闭计划不再写图或新增商品，保留原有列表",async()=>{
  await filteredWarehouse();
  await fillCollectionFilters();
  await panel.evaluate(async()=> {
    const db=(globalThis as any).chrome.storage.local;
    await db.set({collected:[{goods:"910099",count:0,game:"王者荣耀"}]});
  });
  let allowDownload!:()=>void;
  const blocked=new Promise<void>(resolve=>{allowDownload=resolve;});
  let fetching=false;
  await browser.route("https://file.kejinlianmeng.com/shot.png",async route=>{
    fetching=true;
    await blocked;
    await route.fulfill({contentType:"image/png",body:Buffer.from(png,"base64")}).catch(()=>{});
  });
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("09:05");
  panel.once("dialog",d=>d.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  await triggerCollectionAlarm();
  try {
    await expect.poll(()=>fetching,{timeout:10000}).toBe(true);
    await panel.locator("#disableCollection").click();
    await expect(panel.locator("#collectionState")).toBeHidden();
  } finally { allowDownload(); }
  await expect.poll(()=>browser.pages().filter(p=>p.url().includes("collectionRun.html")).length).toBe(0);
  const state=await panel.evaluate(async()=> (globalThis as any).chrome.storage.local.get(null));
  expect(state.collected.map((row:any)=>row.goods)).toEqual(["910099"]);
  expect(Object.keys(state).some(key=>key.startsWith("shot:"))).toBe(false);
  expect(state.collectionPlan.enabled).toBe(false);
  expect(state.jobs||[]).toEqual([]);
  expect(contacted).not.toContain("weibo.com");
});

test("氪金定时采集遇到登录页停止，恢复后仅重试无图失败商品",async()=>{
  const {details}=await filteredWarehouse();
  await fillCollectionFilters();
  await panel.evaluate(async()=> {
    const db=(globalThis as any).chrome.storage.local;
    await db.set({collected:[{goods:"910002",count:0,error:"读取详情失败"},{goods:"910005",count:1,error:"配图未完成"}],
      "shot:910005:0":"保留以前的配图"});
  });
  let expired=true;
  await browser.route(origin+"/account/recycle_warehouse/kr_detail/**",route=>expired ?
    route.fulfill({contentType:"text/html",body:'<meta charset="utf-8"><title>氪金联盟登录</title><form class="login"></form>'}) :
    route.fallback());
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("08:30");
  panel.once("dialog",d=>d.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("重新登录",{timeout:10000});
  expired=false;
  await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("重试成功 1",{timeout:10000});
  const state=await panel.evaluate(async()=> (globalThis as any).chrome.storage.local.get(null));
  expect(state.collected).toHaveLength(2);
  expect(state.collected[0]).toMatchObject({goods:"910002",count:1,error:""});
  expect(state.collected[1]).toMatchObject({goods:"910005",count:1,error:"配图未完成"});
  expect(state["shot:910005:0"]).toBe("保留以前的配图");
  expect(details).toEqual(["910002","910007"]);
  expect(state.jobs||[]).toEqual([]);
});

async function stockFixture() {
  const list="/account/recycle_warehouse/index/kr";
  const detail="/account/recycle_warehouse/kr_detail/";
  const fixtures={
    rows:[["830001","1500.00","1000","1684","已上架"],["830002","1200","900","1400","在售"]],
    snapshots:new Map<string,string>(),
    detailRequests:[] as string[], images:0,
  };
  await browser.route(origin+"/**",async route=>{
    const url=new URL(route.request().url());
    const html=(body:string)=>route.fulfill({contentType:"text/html",body:'<meta charset="utf-8">'+body});
    if (url.pathname==="/panel") return html('<iframe src="'+list+'?game_id=1"></iframe>');
    if (url.pathname===list) return html('<table><thead><tr><th>商品编号</th><th>游戏</th><th>标题</th><th>卖家原价</th><th>商户提货价(折扣后)</th><th>选号网展示价</th><th>商品状态</th></tr></thead><tbody>'+
      fixtures.rows.map(([goods,original,cost,display,status])=>'<tr><td>'+goods+'</td><td>王者荣耀/苹果QQ/默认服</td><td><a href="'+detail+goods+'">王者荣耀 123皮肤</a></td><td>'+original+'</td><td>'+cost+'</td><td>'+display+'</td><td>'+status+'</td></tr>').join("")+'</tbody></table>');
    if (url.pathname.startsWith(detail)) {
      const id=url.pathname.slice(detail.length);
      fixtures.detailRequests.push(id);
      if (route.request().method()!=="GET") return route.abort();
      return html(fixtures.snapshots.get(id) ?? '<table><tr><td>游戏截图</td><td><img src="https://file.kejinlianmeng.com/game.png"></td></tr></table>');
    }
    return route.abort();
  });
  await browser.route("https://file.kejinlianmeng.com/game.png",route=>{
    fixtures.images++;
    return route.fulfill({contentType:"image/png",body:Buffer.from(png,"base64")});
  });
  const tab=await browser.newPage();
  await tab.goto(origin+"/panel");
  const collect=async(expected:string)=>{
    await tab.reload();
    await panel.locator("#collect").click();
    await expect(panel.locator("#notice")).toContainText(expected,{timeout:12000});
    await expect(panel.locator("#collect")).toBeEnabled();
  };
  const state=()=>panel.evaluate(async()=> (globalThis as any).chrome.storage.local.get(null));
  return {fixtures,tab,collect,state};
}

test("氪金商品同步价格和上下架不受新货筛选限制，仅商品管理提示价格变动，已读后同价不重复提醒",async()=>{
  const {fixtures,collect,state}=await stockFixture();
  await collect("新增 2");
  const first=await state();
  expect(first.collected[0].priceAlert).toBeUndefined();
  fixtures.rows=[["830001","1499.99","1050.20","1684.00","已下架"],["830002","1200.00","900.00","1400","已售出"],["830003","900","600","1200","下架"]];
  await panel.locator("#maxCost").fill("500");
  await collect("新增 0");
  const saved=await state();
  expect(saved.collected).toHaveLength(2);
  const one=saved.collected[0];
  expect(one).toMatchObject({goods:"830001",original:"1499.99",cost:"1050.20",shelfStatus:"已下架",capturedAt:first.collected[0].capturedAt});
  expect(one.priceAlert.changes).toEqual(expect.arrayContaining([
    {label:"原价",before:"1500.00",after:"1499.99",delta:"-0.01"},
    {label:"折后提货价",before:"1000.00",after:"1050.20",delta:"+50.20"},
  ]));
  expect(one.priceAlert.changes).toHaveLength(2);
  expect(saved.collected[1].shelfStatus).toBe("已售出");
  expect(saved.collected[1].priceAlert).toBeUndefined();
  expect(fixtures.images).toBe(4);
  expect(fixtures.detailRequests).toEqual(["830001","830002"]);
  expect(saved["shot:830001:0"]).toEqual(first["shot:830001:0"]);
  await expect(panel.locator("#notice")).not.toContainText("变价");
  const ui=await openCollectionErp();
  await expect(ui.locator("#priceAlertsToggle")).toBeHidden();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  await expect(ui.locator("#priceAlertCount")).toHaveText("1");
  await ui.locator("#priceAlertsToggle").click();
  const tr=ui.locator("#productRows tr");
  await expect(tr).toHaveCount(1);
  for (const label of ["830001","已下架","1500.00","1499.99","-0.01","1000.00","1050.20","+50.20"]) await expect(tr).toContainText(label);
  await collect("新增 0");
  expect((await state()).collected[0].priceAlert.id).toBe(one.priceAlert.id);
  await tr.getByRole("button",{name:"标为已读"}).click();
  await expect.poll(async()=>!!(await state()).collected[0].priceAlert).toBe(false);
  await collect("新增 0");
  expect((await state()).collected[0].priceAlert).toBeUndefined();
  await ui.locator("#resetFilters").click();
  await ui.locator("#shelfFilter").selectOption({label:"已售出"});
  await expect(tr).toHaveCount(1);
  await expect(tr).toContainText("830002");
  fixtures.rows[0]=["830001","1499.99","1000","1684.00","在售"];
  await collect("新增 0");
  const back=(await state()).collected[0];
  expect(back.shelfStatus).toBe("在售");
  expect(back.priceAlert.id).not.toBe(one.priceAlert.id);
  expect(back.priceAlert.changes[0].delta).toBe("-50.20");
  expect(contacted.some(host=>host.includes("weibo")||host.includes("127.0.0.1"))).toBe(false);
});

test("氪金商品同步在定时采集时核对页外商品，明确下架才更新，旧图和挂售价及发布任务不变",async()=>{
  const {fixtures,collect,state}=await stockFixture();
  await collect("新增 2");
  const jobs=[{goods:"830001",code:"YYW001",price:"1100.00",copy:"YYW001 ¥1100.00",count:1,status:"ready",url:"https://weibo.com/p/100808"+"1".repeat(32)}];
  const products=[{goods:"830001",code:"YYW001",price:"1100.00",floorPrice:"1388",privatePrice:"1800.00",revision:"saved"}];
  await panel.evaluate(async data=> (globalThis as any).chrome.storage.local.set(data),{jobs,products});
  const first=await state();
  fixtures.rows=[["830001","1555.00","1000.01","1699","在售"]];
  fixtures.snapshots.set("830002",'<table><tr><td>商品编号</td><td>830002</td></tr><tr><td>商品状态</td><td>已下架</td></tr><tr><td>商户提货价(折扣后)</td><td>¥950.50</td></tr></table><img src="https://file.kejinlianmeng.com/game.png">');
  await panel.locator("#autoCollect").check();
  await panel.locator("#collectionTimes").fill("08:00");
  panel.once("dialog",d=>d.accept());
  await panel.locator("#saveCollection").click();
  await expect(panel.locator("#collectionState")).toContainText("下次");
  const ui=await openCollectionErp();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  await triggerCollectionAlarm();
  await expect(panel.locator("#collectionReport")).toContainText("新增 0",{timeout:12000});
  const updated=await state();
  expect(updated.collected[1]).toMatchObject({goods:"830002",cost:"950.50",shelfStatus:"已下架"});
  expect(updated.collected[0]).toMatchObject({original:"1555.00",cost:"1000.01",display:"1699"});
  expect(updated.jobs).toEqual(jobs);
  expect(updated.products).toEqual(products);
  expect(updated["shot:830002:0"]).toEqual(first["shot:830002:0"]);
  await expect(ui.locator("#priceAlertCount")).toHaveText("2");
  await expect(ui.locator("#productRows tr").first().locator(".amount")).toHaveText(["1000.01","1388","1800.00"]);
  expect(fixtures.images).toBe(4);
  expect(contacted).not.toContain("weibo.com");
});

test("氪金商品同步支持商品管理手动核对，空页、串号、登录过期不能清空价格或误判下架",async()=>{
  const {fixtures,tab,collect,state}=await stockFixture();
  await collect("新增 2");
  await tab.close();
  fixtures.snapshots.set("830001",'<table><tr><td>商品编号</td><td>830009</td></tr><tr><td>商品状态</td><td>已下架</td></tr><tr><td>卖家原价</td><td>7777</td></tr></table>');
  fixtures.snapshots.set("830002","<main>稍后重试</main>");
  const ui=await openCollectionErp();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  const button=ui.locator("#syncProducts");
  await expect(button).toBeEnabled({timeout:2000});
  await button.click();
  await expect.poll(async()=> (await state()).collected.filter((r:any)=>r.syncIssue).length).toBe(2);
  const data=await state();
  expect(data.collected[0]).toMatchObject({original:"1500.00",cost:"1000",shelfStatus:"在售"});
  expect(data.collected[1]).toMatchObject({cost:"900",shelfStatus:"在售"});
  expect(data.collected.every((r:any)=>!r.priceAlert)).toBe(true);
  fixtures.snapshots.set("830001",'<title>氪金联盟登录</title><form class="login"></form>');
  await button.click();
  await expect(ui.locator("#notice")).toContainText("登录");
  expect((await state()).collected[0].cost).toBe("1000");
  expect(fixtures.detailRequests.at(-1)).toBe("830001");
});

test("氪金商品同步保留已保存的挂售价并跟随原价，连续变价与旧窗口误点已读互不覆盖",async()=>{
  const {fixtures,collect,state}=await stockFixture();
  await collect("新增 2");
  const ui=await openCollectionErp();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  const item=ui.locator("#productRows tr").filter({hasText:"830001"});
  await item.getByRole("button",{name:"编辑"}).click();
  await ui.getByLabel("挂售价（元）").fill("1777.00");
  await ui.getByRole("button",{name:"保存商品"}).click();
  await expect(item).toContainText("1777.00");
  fixtures.rows[0]=["830001","1400.00","900","1684.00","在售"];
  await collect("新增 0");
  const previous=(await state()).collected[0].priceAlert;
  fixtures.rows[0]=["830001","1400","850","1684.00","在售"];
  await collect("新增 0");
  const data=await state();
  const alert=data.collected[0].priceAlert;
  expect(alert.id).not.toBe(previous.id);
  expect(alert.changes).toEqual(expect.arrayContaining([
    {label:"原价",before:"1500.00",after:"1400.00",delta:"-100.00"},
    {label:"折后提货价",before:"900.00",after:"850.00",delta:"-50.00"}
  ]));
  await expect(item.locator("td.amount")).toHaveText(["850","1400","1777.00"]);
  const rejected=await panel.evaluate(async id=>{
    const {acknowledgePrice}=await import(new URL("./merchantSync.js",location.href).href);
    return acknowledgePrice("830001",id).then(()=>false,()=>true);
  },previous.id);
  expect(rejected).toBe(true);
  expect((await state()).collected[0].priceAlert.id).toBe(alert.id);
  const next=await openCollectionErp();
  await next.getByRole("tab",{name:"商品管理"}).click();
  await expect(next.locator("#priceAlertCount")).toHaveText("1");
  await next.getByRole("button",{name:"标为已读"}).click();
  await expect(ui.locator("#priceAlertCount")).toHaveText("0");
  expect((await state()).products[0].privatePrice).toBe("1777.00");
});

test("氪金商品同步已确认下架时阻止新入队、预填和预约，不改变原任务或上传图片",async()=>{
  const {fixtures,collect,state}=await stockFixture();
  await collect("新增 2");
  await panel.locator("#wangzhe").click();
  await panel.locator("#maxCost").fill("950");
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#notice")).toContainText("入队 1 条");
  const {jobs}=await state();
  fixtures.rows[0][4]="已下架";
  fixtures.rows[1][4]="已售出";
  await collect("新增 0");
  await panel.locator("#maxCost").fill("");
  await panel.locator("#prepareExisting").click();
  await expect(panel.locator("#notice")).toContainText("入队 0 条");
  await panel.locator("#preview").click();
  await expect(panel.locator("#notice")).toContainText("已售出");
  await panel.locator("#timing summary").click();
  const date=new Date(Date.now()+120000);
  await panel.locator("#when").fill(new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19));
  await panel.locator("#book").click();
  await expect(panel.locator("#notice")).toContainText("已售出");
  await panel.locator('[data-collected="830001"]').getByText("载入审核").click();
  await panel.locator("#copy").fill("YYW002 ¥1100.00 王者荣耀");
  await panel.locator("#add").click();
  await expect(panel.locator("#notice")).toContainText("已下架");
  expect((await state()).jobs).toEqual(jobs);
  expect(contacted).not.toContain("weibo.com");
});

test("商品管理价格更新时间按北京时间到秒，同价核对、下架和已读都不改时间",async()=>{
  const {fixtures,collect,state}=await stockFixture();
  await collect("新增 2");
  const initial=(await state()).collected[0];
  expect(initial.priceUpdatedAt).toBeUndefined();
  const ui=await openCollectionErp();
  await ui.getByRole("tab",{name:"商品管理"}).click();
  await expect(ui.getByRole("columnheader",{name:"价格更新时间",exact:true})).toBeVisible();
  const row=ui.locator("#productRows tr").filter({hasText:"830001"});
  await expect(ui.getByRole("columnheader",{name:"最新价格",exact:true})).toContainText("折后提货价");
  const time=row.locator("td.price-updated");
  await expect(row.locator("td.latest-cost")).toHaveText("—");
  await expect(row.locator("td.amount").first()).toHaveText("1000");
  const clock=(ms:number)=>new Date(ms+8*3600000).toISOString().slice(0,19).replace("T"," ");
  await expect(time).toHaveText("—");
  fixtures.rows[0]=["830001","1500","1000.00","1684","已下架"];
  await collect("新增 0");
  expect((await state()).collected[0].priceUpdatedAt).toBe(initial.priceUpdatedAt);
  fixtures.rows[0][3]="1666.00";
  await collect("新增 0");
  expect((await state()).collected[0].priceUpdatedAt).toBe(initial.priceUpdatedAt);
  await expect(row.locator("td.latest-cost")).toHaveText("—");
  await expect(time).toHaveText("—");
  fixtures.rows[0][2]="925.50";
  await collect("新增 0");
  const changed=(await state()).collected[0];
  expect(changed.priceUpdatedAt).toBeGreaterThan(initial.capturedAt);
  expect(changed.priceUpdatedAt).toBe(changed.priceAlert.at);
  await row.getByRole("button",{name:"标为已读"}).click();
  await expect(ui.locator("#priceAlertCount")).toHaveText("0");
  await collect("新增 0");
  expect((await state()).collected[0].priceUpdatedAt).toBe(changed.priceUpdatedAt);
  await expect(time).toHaveText(clock(changed.priceUpdatedAt));
  await expect(row.locator("td.latest-cost")).toHaveText("925.50");
  fixtures.rows[0][2]="1050";
  await collect("新增 0");
  await expect(row.locator("td.latest-cost")).toHaveText("1050");
  expect((await state()).collected[0].priceUpdatedAt).toBeGreaterThan(changed.priceUpdatedAt);
});
