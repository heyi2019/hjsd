import { screenshotSamples } from "../support/weibo-screenshots";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { registerWeiboFixture } from "../support/weibo-fixture";
const fixture = registerWeiboFixture();
const topic = "https://weibo.com/p/100808" + "a".repeat(32);
const other = "https://weibo.com/p/100808" + "b".repeat(32);
let png: string;

let browser: BrowserContext;
let panel: Page;
let posts: string[];
let mode: string;
const wangzhe = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";
test.beforeEach(async () => {
  const folder = fixture();
  expect(existsSync(path.join(folder, "manifest.json")), "离线测试夹具应可加载").toBe(true);
  browser = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  });
  posts = [];
  mode = "ok";
  await browser.exposeFunction("recordPost", (value: string) => posts.push(value));
  await browser.route(/^https?:/, async route => {
    if (route.request().url() === "https://api.deepseek.com/chat/completions") {
      return route.fulfill({json: {choices: [{ message: { content: "模拟亮点文案" } }]}});
    }
    const url = route.request().url();
    if (url===ownPost) {
      const text = mode==="wrongCode" ? "¥3700 YYW001X" : "¥3700 YYW001";
      const nav = mode==="switched" ? accountNav.replace("1234567890","99887766") : accountNav;
      return route.fulfill({contentType:"text/html",body:`<meta charset="utf-8">${nav}
        <main><article>
          <div class="woo-pop-wrap _more_test">
            <span class="woo-pop-ctrl" onclick="this.nextElementSibling.hidden=false">更多</span>
            <div hidden>
              <div role="button" onclick="recordPost('删除')">删除</div>
              <div role="button" onclick="document.querySelector('dialog').showModal()">编辑微博 <span>会员</span> 今日剩余10次</div>
            </div>
          </div>
          <header><a href="/u/1234567890">我的账号</a><a href="${ownPost}">刚刚</a></header>
          <div class="_wbtext_test"><a href="${topic}">交易超话</a> ${text}</div>
        </article></main>
        <dialog class="woo-modal-main">编辑微博<textarea>${text}</textarea>
          <button onclick="recordPost('误提交')">发送</button></dialog>`});
    }
    if (url.startsWith("https://yxjyzh.com/")) {
      return route.fulfill({contentType:"text/html", body:'<meta charset="utf-8"><h1>账号详情</h1><div class="description">王者荣耀 苹果区 V10 442皮肤</div><img width="500" height="260" src="data:image/png;base64,'+png+'">'});
    }
    if (![topic, other, wangzhe].includes(url)) return route.abort();
    const verify = ["public", "private", "stale", "ambiguous"].includes(mode);
    if (route.request().resourceType() === "fetch") {
      const guest = !(await route.request().headerValue("cookie"));
      const body = mode === "private" && guest ? feedPost("¥3700 YYW001X") : feedPost("¥3700 YYW001");
      return route.fulfill({contentType:"text/html", body:'<meta charset="utf-8">'+body});
    }
    return route.fulfill({ contentType: "text/html", body: `<meta charset="utf-8">
      <title>王者荣耀交易超话-微博超话社区</title>
      ${mode==="switched" ? accountNav.replace("1234567890","99887766") : verify || mode==="emptyFeed" ? accountNav : ""}
      ${mode === "stale" ? feedPost("¥3700 YYW001") : verify ? feedPost("其他帖子",ownPost+"B") : ""}
      <nav><button onclick="recordPost('错误的全局入口')">发微博</button></nav>
      ${mode === "login" ? "<a>登录</a><a>注册</a>" : ""}
      <div class="_actions_1sn1l_336">
        <div class="_publish_btn_1sn1l_321" onclick="document.querySelector('dialog').showModal()">
          <span class="_publish_text_1sn1l_331">发帖</span>
        </div><span>关注</span>
      </div>
      <dialog class="woo-modal-main">
        <div class="wbpro-layer-tit-text"> 发布到<span class="_stitle_bh9f6_110">${mode === "wrong" ? "其他超话" : "王者荣耀交易"}</span></div>
        <textarea class="_input_1rz8r_8">#王者荣耀交易[超话]#</textarea>
        <label class="woo-checkbox-main"><input type="checkbox" checked> 同步到微博 </label>
        <div class="_picbed_1syq3_2"><input type="file" accept="image/*, .jpg, .png" multiple hidden></div>
        <button id="send"><span><span>发送</span></span></button>
        <div hidden><button>上传视频</button><img alt="定时微博" class="woo-picture-img"></div>
      </dialog>
      <script>
      if ("${mode}" === "follow") {
        document.querySelector('._publish_btn_1sn1l_321').onclick = () => {
          document.body.innerHTML = '<div role="alertdialog">关注超话后才能发帖～<button>加关注</button></div>';
          document.querySelector("button").onclick = () => recordPost("自动关注");
        };
      }
      const file = document.querySelector('input[type=file]');
      const syncBox = document.querySelector('input[type=checkbox]');
      file.onchange = () => {
        file.dataset.uploads = String(Number(file.dataset.uploads || 0)+1);
        if (["reset","edit","late","syncChange"].includes("${mode}")) {
          const initial = document.querySelector('textarea');
          file.dataset.before = initial.value;
          const progress = document.createElement("span");
          progress.textContent = "上传中";
          file.after(progress);
          setTimeout(()=>{
            const replacement = initial.cloneNode();
            replacement.value = "${mode}"==="edit" ? "用户正在编辑" : "#王者荣耀交易[超话]# ";
            initial.replaceWith(replacement);
            if ("${mode}"==="syncChange") syncBox.checked=true;
            if ("${mode}"==="late") replacement.addEventListener("input",()=>{
              setTimeout(()=>{replacement.value="#王者荣耀交易[超话]# "},250);
            },{once:true});
            progress.remove();
          },350);
        }
        for (const image of file.files) {
          const img = new Image();
          img.src = URL.createObjectURL(image);
          img.className = 'preview';
          file.after(img);
        }
      };
      send.onclick = () => {
        recordPost(location.href+' '+syncBox.checked+' '+document.querySelector('textarea').value+' '+file.files.length);
        document.querySelector('dialog').close();
        if ("${mode}"==="feed") {
          document.body.innerHTML = '<article><span>发布成功</span></article><div role="alert">发布失败，请稍后再试</div>';
          return;
        }
        document.body.innerHTML = "<div role=alert>${mode === "unknown" ? "提交处理中" : "发布成功"}</div>";
        if (${verify}) {
          document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(accountNav)});
          setTimeout(()=>document.body.insertAdjacentHTML("beforeend",
            ${JSON.stringify(feedPost("¥3700 YYW001")+(mode==="ambiguous" ? feedPost("¥3700 YYW001",ownPost+"Z") : ""))}),350);
        }
      };
      </script>` });
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
  const source = await browser.newPage();
  png = (await screenshotSamples(source)).phone;
  await source.goto("https://yxjyzh.com/#/game/detail?goods_id=98765&account_id=demo");
  if (test.info().title.includes("ERP")) {
    await source.setContent(`<div class="ai-finder__detail-panel">
      <div class="ant-descriptions-item">区服 苹果区</div>
      <div class="ai-finder__detail-desc">王者荣耀 442皮肤</div>
      <img class="ai-finder__shot" src="data:image/png;base64,${png}">
      <a href="https://yxjyzh.com/#/game/detail?goods_id=12345&account_id=demo">前往选号站下单</a>
    </div>`);
  }
  const id = await worker.evaluate(async () => {
    const api = (globalThis as any).chrome;
    return (await api.tabs.query({url:"https://yxjyzh.com/*"}))[0].id;
  });
  panel = await browser.newPage();
  await panel.goto(new URL("panel.html?source=" + id, worker.url()).href);
});
test.afterEach(async () => { await browser?.close(); });

async function draft(targets: string) {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await expect(panel.locator("#facts")).toHaveValue(/442皮肤/);
  await panel.locator("#price").fill("3700");
  await panel.locator("#topics").fill(targets);
  await panel.getByRole("button",{name:"生成文案"}).click();
  await expect(panel.locator("#copy")).toHaveValue(/3700/);
  await panel.getByRole("button",{name:"加入队列"}).click();
}

async function publish() {
  panel.once("dialog", d => d.accept());
  await panel.getByRole("button",{name:"确认发布"}).click();
}

function localTime(offset: number) {
  const at = new Date(Date.now()+offset);
  return new Date(at.getTime()-at.getTimezoneOffset()*60000).toISOString().slice(0,19);
}

async function bookBatch(delay: number) {
  await expect(panel.getByText("定时发布",{exact:true})).toBeVisible({timeout:2000});
  await panel.getByText("定时发布",{exact:true}).click();
  await panel.getByLabel("开始时间").fill(localTime(delay));
  let question = "";
  panel.once("dialog",async d=>{question=d.message();await d.accept();});
  await panel.getByRole("button",{name:"确认预约"}).click();
  await expect(panel.getByRole("button",{name:"取消预约"})).toBeVisible();
  expect(question).toContain("1234567890");
  expect(question).toContain("YYW001");
  expect(question).toContain("仅超话");
  expect(posts).toHaveLength(0);
}

test("微博铺货定时发布关闭助手后只发已确认任务，重新打开不重发",async()=>{
  mode="public";
  await draft(wangzhe);
  await bookBatch(5000);
  const url=panel.url();
  await panel.evaluate(async other=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    await db.set({jobs:[...jobs,{...jobs[0],id:"later",url:other}]});
  },other);
  await panel.close();
  await expect.poll(()=>posts.length,{timeout:15000}).toBe(1);
  expect(posts[0]).toContain(wangzhe+" false");
  const reopened=await browser.newPage();
  await reopened.goto(url);
  await expect(reopened.locator("[data-status=sent]")).toContainText("未登录可见");
  await expect(reopened.locator("[data-status=ready]")).toHaveCount(1);
  await expect(reopened.getByRole("button",{name:"取消预约"})).toBeHidden();
  expect(posts).toHaveLength(1);
});

test("微博铺货定时发布支持跨面板取消，取消后恢复立即发布入口",async({},info)=>{
  mode="public";
  await draft(topic);
  await bookBatch(60000);
  await expect(panel.locator("#publish")).toBeDisabled();
  const second=await browser.newPage();
  await second.goto(panel.url());
  await expect(second.getByRole("button",{name:"取消预约"})).toBeVisible();
  const area=second.locator("section").filter({has:second.locator("#jobs")});
  for (const colorScheme of ["light","dark"] as const) {
    await second.emulateMedia({colorScheme});
    for (const width of [1440,720,480,360]) {
      await second.setViewportSize({width,height:900});
      expect(await second.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      if (width===1440||width===360) await area.screenshot({path:info.outputPath("booked-"+colorScheme+width+".png")});
    }
  }
  await second.getByRole("button",{name:"取消预约"}).click();
  await expect(panel.locator("#publish")).toBeEnabled();
  await expect(second.locator("#when")).toBeHidden();
  await second.locator("#timing summary").click();
  await expect(second.locator("#when")).toBeVisible();
  for (const width of [360,480,720,1440]) {
    await second.setViewportSize({width,height:900});
    expect(await second.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    if (width===360||width===1440) await area.screenshot({path:info.outputPath("form-"+width+".png")});
  }
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  expect(await panel.evaluate(async ()=>(await (globalThis as any).chrome.alarms.getAll()).length)).toBe(0);
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布拒绝过期时间，取消确认不保留预约",async()=>{
  mode="public";
  await draft(topic);
  await panel.getByText("定时发布",{exact:true}).click();
  const time=panel.getByLabel("开始时间");
  await time.fill(localTime(-60000));
  await panel.getByRole("button",{name:"确认预约"}).click();
  await expect(panel.locator("#notice")).toContainText("未来");
  await time.fill(localTime(60000));
  panel.once("dialog",d=>d.dismiss());
  await panel.getByRole("button",{name:"确认预约"}).click();
  await expect(panel.locator("#notice")).toContainText("取消");
  await expect(panel.locator("#publish")).toBeEnabled();
  expect(await panel.evaluate(async ()=>(await (globalThis as any).chrome.alarms.getAll()).length)).toBe(0);
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布在换号时停止，不上传图片或发送",async()=>{
  mode="public";
  await draft(wangzhe);
  await bookBatch(4000);
  mode="switched";
  await expect(panel.locator("[data-status=paused]")).toContainText("账号",{timeout:12500});
  await expect(panel.locator("#publish")).toBeEnabled();
  const feed=browser.pages().find(p=>p.url()===wangzhe)!;
  expect(await feed.locator("input[type=file]").evaluate((el:HTMLInputElement)=>el.files?.length)).toBe(0);
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布超话信息流未加载时暂停，避免漏检历史原帖",async()=>{
  mode="public";
  await draft(wangzhe);
  await bookBatch(4000);
  mode="emptyFeed";
  await expect(panel.locator("[data-status=paused]")).toContainText("信息流",{timeout:13500});
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布在点击前写入待核对期间休眠，唤醒后不补发",async()=>{
  mode="public";
  await draft(topic);
  await browser.addInitScript(()=>{
    if (location.protocol!=="chrome-extension:" || !location.search.includes("scheduled=")) return;
    const db=(globalThis as any).chrome.storage.local;
    const save=db.set.bind(db);
    db.set=async(data:any)=>{
      await save(data);
      if (data.jobs?.some((j:any)=>j.status==="unknown")) {
        const now=Date.now;
        Date.now=()=>now()+300000;
      }
    };
  });
  await bookBatch(4000);
  await expect(panel.locator("[data-status=paused]")).toContainText("错过",{timeout:12500});
  await expect(panel.locator("#usage")).toContainText("0 / 10");
  expect(posts).toHaveLength(0);
});

test("微博铺货确认整批立即发布后中途切换账号，停止后续上传和发送",async()=>{
  mode="public";
  await panel.locator("#interval").fill("3");
  await draft(topic+"\n"+other);
  await publish();
  await expect.poll(()=>posts.length,{timeout:9000}).toBe(1);
  mode="switched";
  await expect(panel.locator("[data-status=paused]")).toContainText("账号",{timeout:9000});
  expect(posts).toHaveLength(1);
});

test("微博铺货定时发布发现已有同编号同售价的本人原帖时停止",async()=>{
  mode="public";
  await draft(topic);
  await bookBatch(4000);
  mode="stale";
  await expect(panel.locator("#jobs article")).toContainText("已有匹配",{timeout:12500});
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布发现预约配图被替换时取消整批，保留任务供核对",async()=>{
  mode="public";
  await draft(topic);
  await bookBatch(4000);
  await panel.evaluate(async ()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    await db.set({[jobs[0].batch]:["data:image/png;base64,AAA"]});
  });
  await expect(panel.locator("#scheduleStatus")).toContainText("已变化",{timeout:11000});
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布错过两分钟不补发，仅待发布任务可以预约",async()=>{
  mode="public";
  await draft(topic+"\n"+other);
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  await panel.evaluate(async()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    jobs[1].status="paused";
    await db.set({jobs});
  });
  await expect(panel.locator("[data-status=paused]")).toHaveCount(1);
  await bookBatch(60000);
  await expect(panel.locator("#scheduleStatus")).toContainText("1 条");
  await panel.evaluate(async()=>{
    const api=(globalThis as any).chrome;
    const {weiboSchedule}=await api.storage.session.get("weiboSchedule");
    const [alarm]=await api.alarms.getAll();
    await api.storage.session.set({weiboSchedule:{...weiboSchedule,when:Date.now()-121000}});
    await api.alarms.create(alarm.name,{when:Date.now()+150});
  });
  await expect(panel.locator("#scheduleStatus")).toContainText("错过");
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  await expect(panel.locator("[data-status=paused]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
});

test("微博铺货定时发布遇到已知间隔冲突时提示最早时间，不预约无法准时开始的批次",async()=>{
  mode="public";
  await panel.locator("#interval").fill("600");
  await draft(topic+"\n"+other);
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  await panel.evaluate(async()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    Object.assign(jobs[0],{status:"sent",sentAt:Date.now()});
    await db.set({jobs});
  });
  await expect(panel.locator("[data-status=sent]")).toHaveCount(1);
  await panel.getByText("定时发布",{exact:true}).click();
  await panel.getByLabel("开始时间").fill(localTime(90000));
  await panel.getByRole("button",{name:"确认预约"}).click();
  await expect(panel.locator("#notice")).toContainText("最早");
  await expect(panel.locator("#publish")).toBeEnabled();
  expect(posts).toHaveLength(0);
});

test("微博铺货采集图文后逐个超话发布，重复目标和重启均不重复发送", async () => {
  await panel.locator("#interval").fill("1",{timeout:2000});
  await draft(topic+"?from=test\n"+topic+"\n"+other);
  expect(posts).toHaveLength(0);
  await publish();
  await expect(panel.locator("[data-status=sent]")).toHaveCount(2, {timeout: 15000});
  await expect(panel.locator("#jobs strong").first()).toContainText("微博提示发送成功");
  await expect(panel.getByText("撤回人工标记")).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(posts[0]).toMatch(/3700.*YYW001[\s\S]*442皮肤[\s\S]* 1$/);
  expect(posts[1]).toContain(other);
  await panel.reload();
  await expect(panel.locator("[data-status=sent]")).toHaveCount(2, {timeout: 15000});
  await expect(panel.getByRole("button",{name:"确认发布"})).toBeDisabled();
});

test("微博登录失效先暂停，继续后无成功回执的任务必须核对", async () => {
  mode = "login";
  await draft(topic);
  await publish();
  await expect(panel.locator("[data-status=paused]")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText("登录");
  expect(posts).toHaveLength(0);
  mode = "unknown";
  await publish();
  await expect(panel.locator("[data-status=unknown]")).toHaveCount(1, {timeout: 15000});
  await panel.reload();
  await expect(panel.getByRole("button",{name:"确认发布"})).toBeDisabled();
  expect(posts).toHaveLength(1);
});

test("微博铺货拒绝站外地址及普通主页，预览不点击发布", async () => {
  await draft("https://weibo.com.evil.example/p/100808");
  await expect(panel.getByRole("alert")).toContainText("超话");
  await panel.locator("#topics").fill("https://weibo.com/");
  await panel.getByRole("button",{name:"加入队列"}).click();
  await expect(panel.getByRole("button",{name:"确认发布"})).toBeDisabled();
  await panel.locator("#topics").fill(topic);
  await panel.getByRole("button",{name:"加入队列"}).click();
  await panel.getByRole("button",{name:"预填检查"}).click();
  await expect(panel.getByRole("alert")).toContainText("已预填");
  expect(posts).toHaveLength(0);
});

test("ERP 详情采集与文案生成后售价变动阻止旧文案，导出台账且不保存密钥", async ({}, info) => {
  await expect(panel.locator("#goods")).toHaveValue("12345");
  await expect(panel.locator("#facts")).toHaveValue(/苹果区.*442皮肤/);
  await panel.locator("#price").fill("3580");
  await panel.locator("fieldset summary").click();
  await panel.locator("#longCopy").uncheck();
  await panel.locator("#key").fill("example-only");
  await panel.locator("#topics").fill(topic);
  await panel.locator("#generate").click();
  await expect(panel.locator("#copy")).toHaveValue(/模拟亮点文案/);
  expect(await panel.locator("#copy").inputValue()).not.toMatch(/商品编号|12345/);
  await panel.locator("#price").fill("3700");
  await panel.locator("#add").click();
  await expect(panel.getByRole("alert")).toContainText("重新生成");
  await panel.locator("#generate").click();
  await panel.locator("#add").click();
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  await expect(panel.locator("#code")).toHaveValue("YYW002");
  const storage = await panel.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  expect(JSON.stringify(storage)).not.toContain("example-only");
  const download = panel.waitForEvent("download");
  await panel.locator("#export").click();
  const file = await download;
  const stream = await file.createReadStream();
  let csv = "";
  for await (const data of stream) csv += data.toString();
  expect(csv).toContain('"YYW001","12345","3700"');
  expect(csv).not.toContain("example-only");
  for (const colorScheme of ["light", "dark"] as const) {
    await panel.emulateMedia({ colorScheme });
    for (const width of [1440,961,960,720,641,640,480,360,1440]) {
      await panel.setViewportSize({ width, height: 850 });
      expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (width === 1440 || width === 360)
        await panel.screenshot({path: info.outputPath(colorScheme + width + ".png"), fullPage: true});
    }
  }
  expect(posts).toHaveLength(0);
});

test("微博铺货编辑文案时拒绝相近但错误的价格和编号，取消发布保留队列", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#price").fill("3700");
  await panel.locator("#topics").fill(topic);
  for (const copy of ["¥37000 YYW001", "¥3700 YYW0011", "¥3700 YYW001X", "¥3700 2YYW001", "¥3700 YYW001 YYW002"]) {
    await panel.locator("#copy").fill(copy);
    await panel.locator("#add").click();
    await expect(panel.getByRole("alert")).toContainText("请核对文案");
  }
  await panel.locator("#generate").click();
  await panel.locator("#add").click();
  panel.once("dialog", d => d.dismiss());
  await panel.locator("#publish").click();
  await expect(panel.getByRole("alert")).toContainText("已取消");
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
});

test("微博铺货点击前暂停不发送，恢复后允许继续且预填草稿不会自动重发", async () => {
  await draft(topic);
  await publish();
  await panel.locator("#stop").click();
  await expect(panel.getByRole("alert")).toContainText(/暂停|未点击/);
  expect(posts).toHaveLength(0);
  await panel.locator("#preview").click();
  await expect(panel.locator("[data-status=preview]")).toHaveCount(1);
  await panel.reload();
  await expect(panel.locator("[data-status=preview]")).toHaveCount(1);
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toHaveLength(0);
});

test("王者荣耀交易快捷填入指定超话，预填只打开超话内的发帖窗口", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.getByRole("button", { name: "添加王者荣耀交易" }).click();
  await expect(panel.locator("#topics")).toHaveValue(wangzhe);
  await draft(wangzhe);
  await panel.locator("#preview").click();
  await expect(panel.locator("[data-status=preview]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
});

test("微博要求关注时暂停任务并保持关注状态不变", async () => {
  mode = "follow";
  await draft(wangzhe);
  await publish();
  await expect(panel.getByRole("alert")).toContainText("关注超话后才能发帖");
  await expect(panel.locator("[data-status=paused]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
});

test("超话默认不向个人微博同步，发送时保留站点预置标签", async () => {
  await draft(wangzhe);
  await publish();
  await expect(panel.locator("[data-status=sent]")).toHaveCount(1);
  expect(posts[0]).toContain(" false #王者荣耀交易[超话]#\n💰¥3700");
});

test("明确勾选同步到微博后只对该商品生效", async () => {
  await panel.getByRole("checkbox", { name: "同步到微博" }).check({ timeout: 3000 });
  await draft(wangzhe);
  await expect(panel.getByRole("checkbox", { name: "同步到微博" })).not.toBeChecked();
  await publish();
  await expect(panel.locator("[data-status=sent]")).toHaveCount(1);
  expect(posts[0]).toContain(" true #王者荣耀交易[超话]#");
});

test("发帖窗口的超话名称不一致时在上传前停止", async () => {
  mode = "wrong";
  await draft(wangzhe);
  await publish();
  await expect(panel.locator("[data-status=paused]")).toHaveCount(1);
  expect(posts).toHaveLength(0);
  const page = browser.pages().find(p => p.url() === wangzhe)!;
  await expect(page.locator('textarea')).toHaveValue("#王者荣耀交易[超话]#");
  await expect(page.locator('input[type=file]')).toHaveValue("");
});

test("微博单帖允许20张配图并阻止21张进入队列", async () => {
  await expect(panel.locator("#images img")).toHaveCount(1);
  await panel.locator("#autoMerge").uncheck();
  await panel.locator("#files").setInputFiles(Array.from({length:20},(_,i)=>({
    name:i+".png", mimeType:"image/png", buffer:Buffer.from(png,"base64"),
  })));
  await expect(panel.locator("#images img")).toHaveCount(21);
  await draft(topic);
  await expect(panel.getByRole("alert")).toContainText("20 张",{timeout:2000});
  await expect(panel.locator("#jobs article")).toHaveCount(0);
  await panel.locator("#images button").last().click();
  await panel.locator("#add").click();
  await expect(panel.locator("#jobs article")).toContainText("20 张");
  await publish();
  await expect.poll(()=>posts).toHaveLength(1);
  expect(posts[0]).toMatch(/ 20$/);
});

test("多于20张截图可全部拼成一张并还原，微博模拟预填只上传拼图", async () => {
  await expect(panel.locator("#images img")).toHaveCount(1);
  await panel.locator("#files").setInputFiles(Array.from({length:21},(_,i)=>({
    name:i+".png", mimeType:"image/png", buffer:Buffer.from(png,"base64"),
  })));
  await expect(panel.locator("#restore")).toBeVisible();
  await expect(panel.locator("#images img")).toHaveCount(1);
  await expect(panel.locator("#images img")).toHaveAttribute("src",/^data:image\/jpeg;base64,/);
  await expect(panel.locator("#notice")).toContainText("22 张");
  await panel.locator("#restore").click();
  await expect(panel.locator("#images img")).toHaveCount(22);
  await panel.locator("#merge").click();
  await draft(topic);
  await expect(panel.locator("#jobs article")).toContainText("1 张");
  await panel.locator("#preview").click();
  await expect(panel.locator("#notice")).toContainText("已预填");
  expect(posts).toHaveLength(0);
});

test("微博铺货 AI描述按案例001整理长版，只用本号价格、编号和分组清单", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#facts").fill("苹果Q区 V10 2典藏 1无双 89传说 131英雄 383皮肤\n【传说皮】音你心动-小乔,音你心动-周瑜\n【无双皮】真我赫兹(瑶)(瑶无双)\n【荣耀水晶】天鹅之梦(小乔典藏),幻阙歌(貂蝉典藏),武则天\n【稀有英雄】敖隐(小龙人)");
  await panel.locator("#price").fill("3800");
  await panel.locator("#generate").click();
  await expect(panel.locator("#copy")).toHaveValue(/3800/);
  const copy = await panel.locator("#copy").inputValue();
  expect(copy).toContain("💰¥3800｜编号：YYW001");
  expect(copy).not.toMatch(/商品编号|98765/);
  expect(copy).toContain("2典藏 1无双 89传说｜131英雄 383皮肤");
  expect(copy).toMatch(/✨稀有英雄：敖隐（小龙人）[\s\S]+💎荣耀典藏（2）：天鹅之梦（小乔）、幻阙歌（貂蝉）[\s\S]+⚔️无双：真我赫兹（瑶）/);
  expect(copy).toContain("传说89（部分展示）：音你心动（小乔）、音你心动（周瑜）");
  expect(copy).not.toMatch(/武则天|5600|YYW410|议价|营地/);
  await panel.locator("#topics").fill(topic);
  await panel.locator("#add").click();
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  expect(posts).toEqual([]);
});

test("微博铺货 AI描述同步学习库跨页匹配启用样本，停用后清除旧格式且不留案例原文", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  const source = browser.pages().find(p=>p.url().startsWith("https://yxjyzh.com/"))!;
  const id = await browser.serviceWorkers()[0].evaluate(async () =>
    (await (globalThis as any).chrome.tabs.query({url:"https://yxjyzh.com/*"}))[0].id);
  const start = panel.url().split("?")[0]+"?source="+id;
  await source.goto("https://yxjyzh.com/#/workbench/artwork/describe/samples");
  const row = (i:number,enabled:boolean) => `<article class="art-training-row"><details>
    <summary>#${i} · 员工　<span>${enabled?"已启用":"已停用"}</span></summary>
    <div class="art-training-pair"><div><strong>原文</strong><p>V10 2典藏 1无双 苹果QQ</p></div>
    <div><strong>成稿</strong><p>💰8888｜编号：SECRET123\n${i===1?"🌟":"💕"}无双：案例甲、案例乙\n⭐荣耀典藏：案例丙 / 案例丁\n可议价</p></div></div></details></article>`;
  const sync = async (enabled:boolean) => {
    await source.bringToFront();
    await source.setContent(`<section class="art-page"><div class="ant-card-head-title">训练样本 · 11</div>
      <div id="rows">${Array.from({length:10},(_,i)=>row(11-i,false)).join("")}</div>
      <ul aria-label="训练样本分页"><li class="ant-pagination-item-active">1</li>
      <li class="ant-pagination-next"><button>下一页</button></li></ul></section>`);
    await source.locator("button").evaluate((b,html) => {
      b.onclick=()=>{document.querySelector("#rows")!.innerHTML=html;document.querySelector(".ant-pagination-item-active")!.textContent="2";};
    },row(1,enabled));
    await panel.goto(start);
    await expect(panel.locator("#library")).toContainText(enabled?"已同步 1 条":"已同步 0 条",{timeout:6000});
    await panel.locator("#goods").fill("98765");
    await panel.locator("#price").fill("3700");
    await panel.locator("#facts").fill("苹果QQ V10 2典藏 1无双【荣耀水晶】天鹅之梦、幻阙歌【无双皮】青丘九尾");
    await panel.locator("#generate").click();
  };
  await sync(true);
  await expect(panel.locator("#copy")).toHaveValue(/🌟无双：青丘九尾[\s\S]*⭐荣耀典藏（2）：天鹅之梦 \/ 幻阙歌/);
  await expect(panel.locator("#notice")).toContainText("样本 #1");
  const stored = await panel.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  expect(JSON.stringify(stored)).not.toMatch(/SECRET|8888|案例甲|议价|员工/);
  await sync(false);
  await expect(panel.locator("#copy")).toHaveValue(/💎荣耀典藏（2）：天鹅之梦、幻阙歌[\s\S]*⚔️无双：青丘九尾/);
});

test("微博铺货 AI描述只接受有效的分类结果，拒绝模型编造的资产和售价", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#price").fill("3900");
  await panel.locator("fieldset summary").click();
  await panel.locator("#key").fill("test-only");
  await panel.locator("#facts").fill("苹果QQ V10，天鹅之梦，秋月华灯天幕");
  let request = "";
  let answer = '["基本","典藏","装扮"]';
  await browser.route("https://api.deepseek.com/chat/completions", route=>{
    request=route.request().postData()!;
    return route.fulfill({json:{choices:[{message:{content:answer}}]}});
  });
  await panel.locator("#generate").click();
  await expect(panel.locator("#copy")).toHaveValue(/💎荣耀典藏：天鹅之梦[\s\S]*🎀装扮：秋月华灯天幕/);
  expect(request).not.toMatch(/3900|YYW001|98765|YYW410/);
  answer = '["基本","¥999 虚构典藏","装扮"]';
  await panel.locator("#generate").click();
  await expect(panel.locator("#notice")).toContainText("本地");
  await expect(panel.locator("#copy")).not.toHaveValue(/999|虚构|YYW410/);
  await expect(panel.locator("#copy")).toHaveValue(/天鹅之梦/);
});

test("微博铺货 AI描述按本号清单归类，未知皮肤不采用模型猜测的品质", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#price").fill("3900");
  await panel.locator("fieldset summary").click();
  await panel.locator("#key").fill("test-only");
  await panel.locator("#facts").fill("苹果QQ V10，青丘九尾，天鹅之梦，紫瑶，至美化雀舞，秋月华灯天幕");
  await browser.route("https://api.deepseek.com/chat/completions", route=>route.fulfill({
    json:{choices:[{message:{content:'["基本","配置","配置","传说","典藏","装扮"]'}}]}
  }));
  await panel.locator("#generate").click();
  const copy=panel.locator("#copy");
  await expect(copy).toHaveValue(/💎荣耀典藏：天鹅之梦\n⚔️无双：青丘九尾/);
  await expect(copy).toHaveValue(/其他亮点：紫瑶、至美化雀舞/);
  await expect(copy).not.toHaveValue(/传说|幻阙歌/);
});

test("微博铺货 AI描述复核完整案例001的配置和明细，不带示例报价或议价承诺", async () => {
  const doc = readFileSync(path.resolve(__dirname,"../../../docs/AI作图/描述案例/001_分组清单转长版描述.md"),"utf8");
  const [original,expected]=[...doc.matchAll(/`{3}text\n([\s\S]+?)\n`{3}/g)].map(m=>m[1]);
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#price").fill("3990");
  await panel.locator("#facts").fill("苹果Q区（IQ）·"+original);
  await panel.locator("#generate").click();
  await expect(panel.locator("#copy")).toHaveValue(/3990/);
  const copy=await panel.locator("#copy").inputValue();
  expect(copy.split("\n").slice(1,-2).filter(Boolean)).toEqual(expected.split("\n").slice(1,-2).filter(Boolean));
  expect(copy).not.toMatch(/5600|YYW410|喜欢滴滴|营地：/);
});

async function verifyUploadRedraw(scenario: string) {
  mode=scenario;
  await draft(wangzhe);
  const copy = await panel.locator("#jobs pre").textContent();
  await panel.locator("#preview").click();
  const safe = scenario==="reset" || scenario==="late";
  await expect(panel.locator(safe?"[data-status=preview]":"[data-status=paused]")).toHaveCount(1,{timeout:5000});
  const page = browser.pages().find(p=>p.url()===wangzhe)!;
  await expect(page.locator("input[type=file]")).toHaveAttribute("data-uploads","1");
  await expect(page.locator("input[type=file]")).toHaveAttribute("data-before","#王者荣耀交易[超话]#");
  if (safe) {
    await expect(page.locator("textarea")).toHaveValue("#王者荣耀交易[超话]#\n"+copy);
    await expect(panel.locator("#publish")).toBeDisabled();
  } else {
    await expect(page.locator("textarea")).toHaveValue(scenario==="edit"?"用户正在编辑":"#王者荣耀交易[超话]# ");
  }
  expect(posts).toEqual([]);
}

test("微博铺货上传后编辑框被替换，预填完整正文且不发送", async () => {
  await verifyUploadRedraw("reset");
});

test("微博铺货预填后异步恢复默认标签，自动补正文且不重复传图", async () => {
  await verifyUploadRedraw("late");
});

test("微博铺货上传时用户修改正文，暂停且不覆盖", async () => {
  await verifyUploadRedraw("edit");
});

test("微博铺货上传后同步到微博发生变化，暂停且不发送", async () => {
  await verifyUploadRedraw("syncChange");
});

test("微博铺货每日限额按超话计数，重启后保留额度且预填不占次数", async () => {
  await panel.locator("#daily").fill("1",{timeout:2000});
  await panel.locator("#interval").fill("1");
  await draft(topic+"\n"+other);
  await publish();
  await expect(panel.locator('[data-status="sent"]')).toHaveCount(1,{timeout:9000});
  await expect(panel.locator("#notice")).toContainText("上限");
  await expect(panel.locator('[data-status="ready"]')).toHaveCount(1);
  await panel.reload();
  await expect(panel.locator("#daily")).toHaveValue("1");
  await expect(panel.locator("#publish")).toBeDisabled();
  await panel.locator("#preview").click();
  await expect(panel.locator('[data-status="preview"]')).toHaveCount(1);
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 1");
  expect(posts).toHaveLength(1);
});

test("微博铺货间隔倒计时可暂停，重启仍遵守间隔且不提前上传下一帖", async () => {
  await panel.locator("#interval").fill("120",{timeout:2000});
  await draft(topic+"\n"+other);
  await publish();
  await expect(panel.locator("#notice")).toContainText("秒后处理下一条",{timeout:9000});
  await panel.locator("#stop").click();
  await expect(panel.locator("#notice")).toContainText("暂停");
  await panel.reload();
  await expect(panel.locator("#interval")).toHaveValue("120");
  await publish();
  await expect(panel.locator("#notice")).toContainText("秒后处理下一条");
  await panel.locator("#stop").click();
  await expect(panel.locator('[data-status="ready"]')).toHaveCount(1);
  expect(browser.pages().some(p=>p.url()===other)).toBeFalsy();
  expect(posts).toHaveLength(1);
});

test("微博铺货待核对保留额度，跨日重置且人工确认计入限额", async () => {
  await panel.locator("#daily").fill("1",{timeout:2000});
  await draft(topic+"\n"+other);
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  await panel.evaluate(async ()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    Object.assign(jobs[0],{status:"unknown",attemptAt:Date.now()});
    await db.set({jobs});
  });
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 1");
  await expect(panel.locator("#publish")).toBeDisabled();
  await panel.evaluate(async ()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    jobs[0].attemptAt=Date.now()-86400000*2;
    await db.set({jobs});
  });
  await expect(panel.locator("#usage")).toContainText("今日已用 0 / 1");
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.accept()),panel.getByText("已核实发出").click()]);
  await expect(panel.locator("#usage")).toContainText("今日已用 0 / 1");
  await panel.locator("#preview").click();
  await expect(panel.locator('[data-status="preview"]')).toHaveCount(1);
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.accept()),panel.getByText("已核实发出").click()]);
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 1");
  expect(posts).toEqual([]);
});

test("微博铺货旧版人工标记可撤回待核对，保留原图和额度且不连带重发",async()=>{
  await draft(topic+"\n"+other);
  await expect(panel.locator("#jobs article")).toHaveCount(2);
  const before=await panel.evaluate(async()=>{
    const db=(globalThis as any).chrome.storage.local;
    const {jobs}=await db.get("jobs");
    Object.assign(jobs[0],{status:"sent",message:"人工核对",updated:new Date().toLocaleString("zh-CN",{hour12:false})});
    jobs[1].code="YYW003";
    await db.set({jobs});
    return {jobs,images:(await db.get(jobs[0].batch))[jobs[0].batch]};
  });
  const first=panel.locator("#jobs article").first();
  await expect(first.locator("strong")).toContainText("人工标记已发",{timeout:2200});
  await expect(panel.locator("#nextJob")).toContainText("YYW003");
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.dismiss()),first.getByText("撤回人工标记").click()]);
  await expect(first.locator("strong")).toContainText("人工标记已发");
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.accept()),first.getByText("撤回人工标记").click()]);
  await expect(first).toHaveAttribute("data-status","unknown");
  await panel.reload();
  await expect(first.locator("strong")).toContainText("待核对");
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 10");
  await expect(panel.locator("#nextJob")).toContainText("YYW003");
  const after=await panel.evaluate(async()=>(globalThis as any).chrome.storage.local.get(null));
  expect(after.jobs[1]).toEqual(before.jobs[1]);
  expect(after.jobs[0]).toMatchObject({...before.jobs[0],status:"unknown",updated:expect.any(String),message:expect.stringContaining("不会自动重发")});
  expect(after[before.jobs[0].batch]).toEqual(before.images);
  expect(posts).toEqual([]);
  expect(browser.pages().some(p=>p.url().startsWith("https://weibo.com/"))).toBeFalsy();
});

test("微博铺货预填点人工已发需要再次确认，取消后保留草稿不记成功",async()=>{
  await draft(topic);
  await panel.locator("#preview").click();
  const row=panel.locator("#jobs article");
  await expect(row).toHaveAttribute("data-status","preview");
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.dismiss()),panel.getByText("已核实发出").click()]);
  await expect(row.getByText("已核实发出")).toBeEnabled({timeout:1800});
  await expect(row).toHaveAttribute("data-status","preview");
  await Promise.all([panel.waitForEvent("dialog").then(d=>d.accept()),panel.getByText("已核实发出").click()]);
  await expect(row.locator("strong")).toContainText("人工标记已发");
  await expect(row).toContainText("未取得微博成功回执");
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toEqual([]);
});

test("微博铺货信息流中的发布成功文案不可替代微博发送回执",async()=>{
  mode="feed";
  await draft(topic);
  await publish();
  await expect(panel.locator("#jobs article")).toContainText("发布失败",{timeout:9000});
  await expect(panel.locator("#jobs article")).toHaveAttribute("data-status","unknown");
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toHaveLength(1);
});

const ownPost = "https://weibo.com/1234567890/RwABc1234";
const accountNav = '<nav><a href="/u/1234567890">我的账号</a></nav>';
function feedPost(body: string, url = ownPost) {
  const uid = new URL(url).pathname.split("/")[1];
  return `<article><header><a href="/u/${uid}">作者</a><a href="${url}">刚刚</a></header>
    <div class="detail_wbtext_X">${body}</div></article>`;
}

async function reviewFeed() {
  await draft(topic);
  await expect(panel.locator("#jobs article")).toHaveCount(1);
  const original = await panel.evaluate(async () => {
    const db = (globalThis as any).chrome.storage.local;
    const {jobs} = await db.get("jobs");
    Object.assign(jobs[0], {status:"unknown", attemptAt: Date.now(), message:"结果未确认"});
    await db.set({jobs});
    return jobs;
  });
  const feed = await browser.newPage();
  await feed.goto(topic);
  const row = panel.locator("#jobs article");
  await expect(row).toHaveAttribute("data-status","unknown");
  const find = row.getByRole("button",{name:"查找超话原帖"});
  await expect(find).toBeVisible({timeout:1500});
  return {feed, find, row, original};
}

test("微博铺货待核对任务只读查找本人超话原帖，核实后保存链接且不重发", async ({},info) => {
  const {feed,find,row,original} = await reviewFeed();
  await feed.setContent(accountNav+feedPost("💰￥3700｜编号：YYW001 苹果区 442皮肤",ownPost+"?from=feed"));
  await find.click();
  await expect(row.getByRole("link",{name:"查看匹配原帖"})).toHaveAttribute("href",ownPost);
  expect(await panel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("jobs")).jobs)).toEqual(original);
  for (const colorScheme of ["light","dark"] as const) {
    await panel.emulateMedia({colorScheme});
    for (const width of [1440,720,480,360]) {
      await panel.setViewportSize({width,height:850});
      expect(await panel.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      if ([1440,360].includes(width)) await row.screenshot({path:info.outputPath(colorScheme+width+".png")});
    }
  }
  panel.once("dialog",d=>d.accept());
  await row.getByText("已核实发出").click();
  await expect(row).toContainText("人工标记已发");
  await panel.reload();
  await expect(row.getByRole("link",{name:"查看已核实原帖"})).toHaveAttribute("href",ownPost);
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 10");
  const downloaded = panel.waitForEvent("download");
  await panel.locator("#export").click();
  expect(readFileSync(await (await downloaded).path(),"utf8")).toContain(ownPost);
  panel.once("dialog",d=>d.accept());
  await row.getByText("撤回人工标记").click();
  await expect(row).toHaveAttribute("data-status","unknown");
  await expect(row.locator('a[href="'+ownPost+'"]')).toHaveCount(0);
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toEqual([]);
});

test("微博铺货查找原帖排除草稿、评论、他人、站外及编号价格误匹配", async () => {
  const {feed,find,row,original} = await reviewFeed();
  const copy = "¥3700 YYW001 商品编号 98765";
  const wrongTopic = await browser.newPage();
  await wrongTopic.goto(other);
  await wrongTopic.setContent(accountNav+feedPost(copy));
  await feed.setContent(accountNav+feedPost(copy,"https://weibo.com/9876543210/RwABc1234")+
    feedPost(copy,"https://weibo.com.invalid/1234567890/RwABc1234")+
    feedPost("¥3700 YYW0012")+feedPost("¥3700.01 YYW001")+feedPost("¥3700 YYW001 商品编号 12345")+
    feedPost("¥3700 2YYW001")+feedPost("¥3700 YYW001 YYW002")+
    feedPost("无关帖子").replace("</article>",`<section class="comment">${copy}</section></article>`)+
    `<dialog open><textarea>${copy}</textarea></dialog><div hidden>${feedPost(copy)}</div>`);
  await find.click();
  await expect(row).toContainText("未找到匹配原帖");
  await expect(row.locator("a")).toHaveCount(1);
  expect(await panel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("jobs")).jobs)).toEqual(original);
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toEqual([]);
});

test("微博铺货查找原帖遇到重复结果或账号不明时清除旧候选，保留待核对", async () => {
  const {feed,find,row} = await reviewFeed();
  const copy = "¥3700 YYW001";
  await feed.setContent(accountNav+feedPost(copy));
  await find.click();
  await expect(row.getByText("查看匹配原帖")).toBeVisible();
  await feed.setContent(accountNav+feedPost(copy)+feedPost(copy,ownPost+"Z"));
  await find.click();
  await expect(row).toContainText("多条");
  await expect(row.locator("a")).toHaveCount(1);
  await feed.setContent(feedPost(copy));
  await find.click();
  await expect(row).toContainText("登录账号");
  await feed.close();
  await find.click();
  await expect(row).toContainText("请先打开");
  await expect(row).toHaveAttribute("data-status","unknown");
  expect(posts).toEqual([]);
});

test("微博铺货成功提示后可核对原帖，区分页面未加载与未匹配，保留微博回执", async () => {
  await draft(topic);
  await publish();
  const row = panel.locator("#jobs article");
  await expect(row).toHaveAttribute("data-status","sent",{timeout:9000});
  const feed = browser.pages().find(page=>page.url()===topic)!;
  const nav = '<div><a href="/">首页</a><a href="/at/weibo">消息</a><a href="/u/1234567890">账号</a></div>';
  await feed.setContent(nav+"加载中");
  const find = row.getByText("查找超话原帖");
  await find.click();
  await expect(row).toContainText("未识别到帖子");
  await feed.setContent(nav+feedPost("¥3700 YYW001"));
  await find.click();
  await expect(row.getByText("查看匹配原帖")).toHaveAttribute("href",ownPost);
  panel.once("dialog",d=>d.accept());
  await row.getByText("保存核实链接").click();
  await expect(row.getByText("移除核实链接")).toBeEnabled();
  await panel.reload();
  await expect(row.getByText("查看已核实原帖")).toHaveAttribute("href",ownPost);
  await expect(row.locator("strong")).toContainText("微博提示发送成功");
  await expect(row.getByText("撤回人工标记")).toHaveCount(0);
  panel.once("dialog",d=>d.accept());
  await row.getByText("移除核实链接").click();
  await expect(row.locator("a")).toHaveCount(1);
  await expect(row).toHaveAttribute("data-status","sent");
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 10");
  expect(posts).toHaveLength(1);
});

test("微博铺货旧队列预览和发送移除商户编号，保留已发原文和内部关联", async () => {
  await draft(topic);
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  const old = "¥3700 YYW001\n442皮肤\n\n商品编号 98765 · 详情请私信";
  await panel.evaluate(async copy => {
    const db = (globalThis as any).chrome.storage.local;
    const {jobs:[job]} = await db.get("jobs");
    await db.set({jobs:[{...job,copy}, {...job,id:"history",status:"sent",copy,url:"https://weibo.com/p/100808"+"b".repeat(32),sentAt:1}]});
  },old);
  await panel.reload();
  await expect(panel.locator("[data-status=ready] pre")).toHaveText("¥3700 YYW001\n442皮肤\n\n详情请私信");
  await expect(panel.locator("[data-status=sent] pre")).toHaveText(old);
  await publish();
  await expect(panel.locator("[data-status=sent]")).toHaveCount(2);
  expect(posts).toHaveLength(1);
  expect(posts[0]).not.toMatch(/商品编号|98765/);
  expect(posts[0]).toContain("详情请私信");
  const {jobs} = await panel.evaluate(() => (globalThis as any).chrome.storage.local.get("jobs"));
  expect(jobs[0].goods).toBe("98765");
  expect(jobs[1].copy).toBe(old);
});

test("微博铺货拦截手填商户编号和原始商品号，避免绕过公开文案检查", async () => {
  await expect(panel.locator("#goods")).toHaveValue("98765");
  await panel.locator("#price").fill("3700");
  await panel.locator("#topics").fill(topic);
  for (const text of ["商户编号：98765","商品编号 12345","货源 98765"]) {
    await panel.locator("#copy").fill("¥3700 YYW001\n"+text);
    await panel.locator("#add").click();
    await expect(panel.getByRole("alert")).toContainText("商户编号");
    await expect(panel.locator("#jobs article")).toHaveCount(0);
  }
});

test("微博铺货旧任务编号不完整时阻止预填和发布",async()=>{
  await draft(topic);
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  await panel.evaluate(async()=>{
    const db = (globalThis as any).chrome.storage.local;
    const {jobs} = await db.get("jobs");
    jobs[0].copy = "¥3700 YYW001X";
    await db.set({jobs});
  });
  for (const id of ["preview","publish"]) {
    await panel.locator("#"+id).click();
    await expect(panel.getByRole("alert")).toContainText("请核对文案");
    await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
    expect(browser.pages().some(p=>p.url()===topic)).toBe(false);
  }
});

test("微博铺货发送后自动核对未登录超话中的新原帖，重启和导出保留核对结果",async({},info)=>{
  mode="public";
  await draft(topic);
  await publish();
  const row = panel.locator("#jobs article");
  await expect(row).toContainText("未登录可见",{timeout:9000});
  await panel.reload();
  await expect(row.getByText("查看匹配原帖")).toHaveAttribute("href",ownPost);
  await expect(row).toContainText("未登录可见");
  for (const colorScheme of ["light","dark"] as const) {
    await panel.emulateMedia({colorScheme});
    for (const width of [1440,720,480,360]) {
      await panel.setViewportSize({width,height:850});
      expect(await panel.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      if (width===1440 || width===360) await row.screenshot({path:info.outputPath(colorScheme+width+".png")});
    }
  }
  const downloaded = panel.waitForEvent("download");
  await panel.locator("#export").click();
  const csv = readFileSync(await (await downloaded).path(),"utf8");
  expect(csv).toContain("未登录可见");
  expect(csv).toContain(ownPost);
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toHaveLength(1);
});

test("微博铺货本人匹配但匿名结果编号不符时保留回执，重新核对不重发",async()=>{
  mode="private";
  await browser.addCookies([{name:"test_session",value:"fixture",url:topic}]);
  await draft(topic);
  await publish();
  const row = panel.locator("#jobs article");
  await expect(row).toContainText("本人已匹配，公开展示待核实",{timeout:9000});
  await expect(row).not.toContainText("未登录可见");
  await expect(row).toHaveAttribute("data-status","sent");
  mode="public";
  await row.getByText("查找超话原帖").click();
  await expect(row).toContainText("未登录可见");
  await panel.reload();
  await expect(row).toContainText("未登录可见");
  await expect(panel.locator("#usage")).toContainText("今日已用 1 / 10");
  expect(posts).toHaveLength(1);
});

test("微博铺货发送前已有匹配或出现多条原帖时不自动认定公开展示",async()=>{
  await panel.locator("#interval").fill("1");
  await panel.locator("#daily").fill("1");
  await draft(topic+"\n"+other);
  mode="stale";
  await publish();
  const duplicate=panel.locator("#jobs article").first();
  await expect(duplicate).toContainText("发送前已有匹配",{timeout:9000});
  await expect(duplicate).toHaveAttribute("data-status","duplicate");
  await expect(duplicate.getByText("查找超话原帖")).toBeEnabled();
  await duplicate.getByText("查找超话原帖").click();
  await expect(duplicate.getByText("查看匹配原帖")).toHaveAttribute("href",ownPost);
  await expect(panel.locator("#usage")).toContainText("0 / 1");
  expect(posts).toHaveLength(0);
  mode="ambiguous";
  await publish();
  const row=panel.locator("#jobs article").nth(1);
  await expect(row).toContainText("多条",{timeout:9000});
  await expect(row).toHaveAttribute("data-status","sent");
  await expect(row.locator("a")).toHaveCount(1);
  await expect(panel.locator("#publish")).toBeDisabled();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toContain(other);
});

test("微博铺货已发任务编辑微博只打开本人原帖编辑器，不重发或改写回执",async()=>{
  mode="public";
  await draft(topic);
  await publish();
  const row=panel.locator("#jobs article");
  await expect(row.getByText("查看匹配原帖")).toBeVisible({timeout:9000});
  const jobs=()=>panel.evaluate(async()=> (await (globalThis as any).chrome.storage.local.get("jobs")).jobs);
  const before=await jobs();
  const edit=row.getByRole("button",{name:"编辑微博",exact:true});
  await expect(edit).toBeEnabled({timeout:2000});
  const opened=browser.waitForEvent("page");
  await edit.click();
  const page=await opened;
  await expect(page.locator("dialog textarea")).toBeVisible();
  await expect(page.locator("dialog textarea")).toHaveValue("¥3700 YYW001");
  await expect(panel.getByRole("alert")).toContainText("已打开");
  expect(await jobs()).toEqual(before);
  await page.close();
  mode="wrongCode";
  await edit.click();
  await expect(panel.getByRole("alert")).toContainText("编号或售价");
  await expect(browser.pages().find(p=>p.url()===ownPost)!.locator("dialog")).not.toBeVisible();
  expect(posts).toHaveLength(1);
});

test("微博铺货按原帖链接编辑微博拦截站外和错误账号，保留原文等待用户提交",async({},info)=>{
  const entry=panel.getByText("按链接编辑微博");
  await expect(entry).toBeVisible({timeout:2000});
  await entry.click();
  const link=panel.getByLabel("微博原帖链接");
  const open=panel.getByRole("button",{name:"打开编辑窗口"});
  await link.fill("https://weibo.com.invalid/1234567890/RwABc1234");
  const count=browser.pages().length;
  await open.click();
  await expect(panel.getByRole("alert")).toContainText("原帖链接");
  expect(browser.pages()).toHaveLength(count);
  mode="switched";
  await link.fill(ownPost+"?from=feed");
  await open.click();
  await expect(panel.getByRole("alert")).toContainText("登录账号");
  const wrong=browser.pages().find(p=>p.url()===ownPost)!;
  await expect(wrong.locator("dialog")).not.toBeVisible();
  await wrong.close();
  mode="ok";
  await open.click();
  await expect(panel.getByRole("alert")).toContainText("已打开");
  const page=browser.pages().find(p=>p.url()===ownPost)!;
  await expect(page.locator("dialog textarea")).toBeEditable();
  await expect(page.locator("dialog textarea")).toHaveValue("¥3700 YYW001");
  for (const colorScheme of ["light","dark"] as const) {
    await panel.emulateMedia({colorScheme});
    for (const width of [1440,720,480,360]) {
      await panel.setViewportSize({width,height:850});
      expect(await panel.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      if (width===360 || width===1440) await panel.locator("#editTools").screenshot({path:info.outputPath(colorScheme+width+".png")});
    }
  }
  expect(posts).toEqual([]);
  await expect(panel.locator("#jobs article")).toHaveCount(0);
});

test("微博铺货队列可用鼠标和键盘查看长图，关闭后保留草稿和任务", async ({},info) => {
  await expect(panel.locator("#images img")).toHaveCount(1);
  await panel.locator("#autoMerge").uncheck();
  const longImage = (await screenshotSamples(panel)).poster;
  await panel.locator("#files").setInputFiles({
    name:"long.png", mimeType:"image/png", buffer:Buffer.from(longImage,"base64"),
  });
  await expect(panel.locator("#images img")).toHaveCount(2);
  await draft(topic);
  const row = panel.locator("#jobs article");
  await expect(row).toHaveAttribute("data-status","ready");
  await panel.locator("#copy").fill("下一件商品草稿");
  const queue = () => panel.evaluate(async()=> (await (globalThis as any).chrome.storage.local.get("jobs")).jobs);
  const before = await queue();
  await row.locator("summary").click();
  await expect(row.locator("details img")).toHaveCount(2);
  await row.locator("details img").last().click();
  const viewer = panel.getByRole("dialog");
  await expect(viewer).toBeVisible({timeout:2000});
  await expect(viewer.locator("img")).toHaveAttribute("src","data:image/png;base64,"+longImage);
  for (const width of [1440,720,480,360]) {
    await panel.setViewportSize({width,height:720});
    await panel.emulateMedia({colorScheme:width===360 ? "dark" : "light"});
    expect(await viewer.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth<=el.clientWidth)).toBe(true);
    if (width===360 || width===1440) await panel.screenshot({path:info.outputPath("queue-"+width+".png")});
  }
  await viewer.evaluate(el=>el.scrollTop=el.scrollHeight);
  await expect(viewer.getByText(/YYW001.*2 \/ 2/)).toBeInViewport({timeout:1500});
  await panel.keyboard.press("Escape");
  const thumbnails = row.locator("details").getByRole("button");
  await expect(thumbnails.last()).toBeFocused();
  await thumbnails.first().press("Enter");
  await expect(viewer.getByText(/YYW001.*1 \/ 2/)).toBeInViewport();
  await expect(viewer.locator("img")).toHaveJSProperty("naturalHeight",360);
  await viewer.getByRole("button",{name:"关闭大图"}).click();
  await expect(thumbnails.first()).toBeFocused();
  await expect(panel.locator("#copy")).toHaveValue("下一件商品草稿");
  expect(await queue()).toEqual(before);
  expect(posts).toEqual([]);
});

async function embeddedAssistant() {
  const host = await browser.newPage();
  await host.route("http://127.0.0.1:5188/**",route=>route.fulfill({
    contentType:"text/html",
    body:'<style>body{margin:0}iframe{display:block;border:none;width:100vw;height:100vh}</style><div id="yyx-weibo-publisher"></div>',
  }));
  await host.goto("http://127.0.0.1:5188/#/workbench/weibo");
  await host.evaluate(()=>window.dispatchEvent(new Event("yyx:weibo:connect")));
  const frame = host.frameLocator("#yyx-weibo-publisher iframe");
  await expect(frame.locator("#topics")).toBeEditable();
  return {host,frame,dialog:frame.getByRole("dialog")};
}

test("微博铺货内嵌发布须核对任务，默认取消、Esc 不发送，确认后仅发送一次",async({},info)=>{
  mode="public";
  await draft(topic);
  const {host,frame,dialog} = await embeddedAssistant();
  await frame.getByRole("tab",{name:"发布队列"}).click();
  const start = frame.locator("#publish");
  await start.click();
  await expect(dialog).toContainText(/YYW001.*¥3700.*仅超话/);
  await expect(dialog).toContainText(topic);
  await expect(start).toBeDisabled();
  await expect(dialog.getByRole("button",{name:"取消"})).toBeFocused();
  await panel.locator("#jobs").getByRole("button",{name:"移除",exact:true}).click();
  await expect(panel.getByRole("alert")).toContainText("另一个铺货页面正在处理任务");
  for (const width of [1440,720,480,360]) {
    await host.setViewportSize({width,height:360});
    await host.emulateMedia({colorScheme:width===360?"dark":"light"});
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await expect(dialog.getByRole("button",{name:"确认发布"})).toBeInViewport();
    if (width===360 || width===1440) await host.screenshot({path:info.outputPath("confirm-"+width+".png")});
  }
  await host.keyboard.press("Escape");
  await expect(frame.getByRole("alert")).toContainText("已取消");
  await expect(frame.locator("#jobs article")).toHaveAttribute("data-status","ready");
  expect(posts).toEqual([]);
  await start.click();
  await dialog.getByRole("button",{name:"确认发布"}).click();
  await expect(frame.locator("#jobs article")).toHaveCount(0,{timeout:10000});
  await frame.getByRole("tab",{name:"发布记录"}).click();
  await expect(frame.locator("#history article")).toHaveAttribute("data-status","sent");
  await expect(frame.locator("#history article")).toContainText("YYW001");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toContain(topic+" false");
});

test("微博铺货内嵌定时发布显示登录账号和范围，取消不创建预约",async()=>{
  mode="public";
  await draft(topic);
  const {frame,dialog} = await embeddedAssistant();
  await frame.getByRole("tab",{name:"发布队列"}).click();
  await frame.locator("#timing summary").click();
  // datetime-local 会去掉零秒，按分钟填写，避免整分时 Playwright 比对原值失败。
  await frame.getByLabel("开始时间").fill(localTime(120000).slice(0,16));
  await frame.locator("#book").click();
  await expect(dialog).toContainText("1234567890");
  await expect(dialog).toContainText(/YYW001.*仅超话/);
  await dialog.getByRole("button",{name:"取消"}).click();
  await expect(frame.getByRole("alert")).toContainText("没有预约");
  await expect(frame.locator("#publish")).toBeEnabled();
  expect(await panel.evaluate(async ()=>(await (globalThis as any).chrome.alarms.getAll()).length)).toBe(0);
  expect(posts).toEqual([]);
});

test("微博铺货内嵌移除须确认，回车默认保留任务及配图",async()=>{
  const photo = await panel.locator("#images img").getAttribute("src");
  await draft(topic);
  const {host,frame,dialog} = await embeddedAssistant();
  await frame.getByRole("tab",{name:"发布队列"}).click();
  const row = frame.locator("#jobs article");
  const remove = row.getByRole("button",{name:"移除",exact:true});
  await remove.click();
  await expect(dialog).toContainText("移除");
  await host.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await row.locator("summary").click();
  await expect(row.locator("img")).toHaveAttribute("src",photo!);
  await remove.click();
  await dialog.getByRole("button",{name:"移除任务"}).click();
  await expect(panel.locator("#jobs article")).toHaveCount(0);
  expect(posts).toEqual([]);
});

test("微博铺货内嵌取消覆盖草稿或移除采集记录后仍可载入原图",async()=>{
  await expect(panel.locator("#images img")).toHaveCount(1);
  await panel.evaluate(async image=>{
    await (globalThis as any).chrome.storage.local.set({
      collected:[{goods:"98765",game:"王者荣耀",facts:"442皮肤",count:1,filtered:0}],
      "shot:98765:0":image,
    });
  },"data:image/png;base64,"+png);
  const {frame,dialog} = await embeddedAssistant();
  const row = frame.locator("#collected article");
  await expect(row.getByText("载入审核")).toBeEnabled();
  const manage = frame.getByRole("tab",{name:"商品管理"});
  const capture = frame.getByRole("tab",{name:"商品采集"});
  await manage.click();
  await frame.getByRole("button",{name:"新增商品"}).click();
  await frame.locator("#copy").fill("未保存草稿");
  await capture.click();
  await row.getByText("载入审核").click();
  await expect(dialog).toContainText(/98765.*草稿/);
  await dialog.getByRole("button",{name:"取消"}).click();
  await expect(capture).toHaveAttribute("aria-selected","true");
  await manage.click();
  await expect(frame.locator("#copy")).toHaveValue("未保存草稿");
  await capture.click();
  await row.getByText("移除").click();
  await expect(dialog).toContainText(/98765.*原图/);
  await dialog.getByRole("button",{name:"取消"}).click();
  await row.getByText("载入审核").click();
  await dialog.getByRole("button",{name:"替换草稿"}).click();
  await expect(manage).toHaveAttribute("aria-selected","true");
  await expect(frame.locator("#draft")).toBeVisible();
  await expect(frame.locator("#images img")).toHaveAttribute("src","data:image/png;base64,"+png);
  await expect(frame.locator("#copy")).toHaveValue("");
});

async function sharedStockAssistant() {
  await browser.addInitScript(() => {
    window.addEventListener("yyx:weibo:ready",()=>{ (window as any).stockReady = true; },true);
  });
  const ui = await embeddedAssistant();
  await ui.host.waitForFunction(()=> (window as any).stockReady, undefined, {timeout:3000});
  await ui.host.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const url = new URL(frame.src);
    const channel = new MessageChannel();
    (window as any).stock = "在售";
    channel.port1.onmessage = ({data}) => {
      const capture = {syncedAt:100, shelfStatus:(window as any).stock};
      const result = {items:[{goods:"98765",capture}]};
      channel.port1.postMessage({id:data.id,result});
    };
    frame.contentWindow!.postMessage({type:"yyx:weibo:products",token:url.hash.slice(1)},url.origin,[channel.port2]);
  });
  await expect(ui.frame.locator("#productSharedState")).toContainText("已同步");
  await ui.frame.getByRole("tab",{name:"发布队列"}).click();
  return ui;
}

test("微博共享货源预约后跨端下架，独立执行页停止且不上传",async()=>{
  mode = "public";
  await draft(topic);
  const {host,frame,dialog} = await sharedStockAssistant();
  await frame.getByText("定时发布",{exact:true}).click();
  await frame.locator("#when").fill(localTime(6000));
  await frame.locator("#book").click();
  await expect(dialog).toContainText("ERP");
  await dialog.getByRole("button",{name:"确认预约"}).click();
  await expect(frame.locator("#cancelSchedule")).toBeVisible();
  await host.evaluate(() => { (window as any).stock = "已下架"; });
  await expect(panel.locator("#scheduleStatus")).toContainText(/下架|不可售/,{timeout:12000});
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  expect(browser.pages().filter(page=>page.url()===topic)).toHaveLength(0);
  expect(posts).toEqual([]);
});

test("微博共享货源入队后关闭连接，独立预填拦截，重连核实在售可预填",async()=>{
  await panel.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.set({collected:[{goods:"98765",syncedAt:100,warehouse:true,
      shelfStatus:"在售",count:0,filtered:0}]});
  });
  const {host,frame} = await sharedStockAssistant();
  await frame.getByRole("tab",{name:"商品管理"}).click();
  await frame.locator('button[data-goods="98765"]').click();
  await frame.locator("#price").fill("3700");
  await frame.locator("#facts").fill("王者荣耀");
  await frame.locator("#copy").fill("YYW001 ¥3700 王者荣耀");
  await frame.locator("#topics").fill(topic);
  await frame.locator("#files").setInputFiles({name:"one.png",mimeType:"image/png",buffer: Buffer.from(png,"base64")});
  await expect(frame.locator("#images img")).toHaveCount(1);
  await frame.locator("#add").click();
  await expect(panel.locator("[data-status=ready]")).toHaveCount(1);
  await host.close();
  await panel.locator("#preview").click();
  await expect(panel.locator("#notice")).toContainText("ERP",{timeout:3500});
  expect(browser.pages().filter(page=>page.url()===topic)).toHaveLength(0);
  await sharedStockAssistant();
  await panel.locator("#preview").click();
  await expect(panel.locator("[data-status=preview]")).toHaveCount(1);
  expect(posts).toEqual([]);
});

test("微博共享货源确认后再核实，提交前发现状态变化不点击发送",async()=>{
  await draft(topic);
  const {host,frame,dialog} = await sharedStockAssistant();
  await frame.locator("#publish").click();
  await expect(dialog).toContainText("YYW001");
  await host.evaluate(() => { (window as any).stock = "已下架"; });
  // 模拟人工核对耗时，跨过扩展同批查询合并窗口。
  await host.waitForTimeout(1100);
  await dialog.getByRole("button",{name:"确认发布"}).click();
  await expect(frame.locator("#notice")).toContainText(/下架|不可售/,{timeout:5000});
  expect(posts).toEqual([]);
});
