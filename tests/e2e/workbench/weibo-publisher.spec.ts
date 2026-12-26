import { localPanel, publisherHost } from "./weibo-publisher-host";
import { screenshotSamples } from "../support/weibo-screenshots";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

const folder = path.resolve(__dirname, "../../../desktop/workbench/weibo_publisher");
const topic = "https://weibo.com/p/100808" + "a".repeat(32);
const other = "https://weibo.com/p/100808" + "b".repeat(32);
let png: string;

let browser: BrowserContext;
let panel: Page;
let posts: string[];
let mode: string;
const wangzhe = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";
let host: Awaited<ReturnType<typeof publisherHost>>;
test.beforeEach(async () => {
  host = await publisherHost(folder);
  browser = host.context;
  posts = [];
  mode = "ok";
  await browser.exposeFunction("recordPost", (value: string) => posts.push(value));
  await browser.route(/^https?:/, async route => {
    if (route.request().url().startsWith("http://127.0.0.1:5197/")) return route.fallback();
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
      return route.fulfill({headers:{"Access-Control-Allow-Origin":"*"},contentType:"text/html", body:'<meta charset="utf-8">'+body});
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
  panel = await browser.newPage();
  await panel.goto(localPanel + "?source=" + host.register(source));
});
test.afterEach(async () => { await host?.close(); });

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

test("微博铺货确认整批立即发布后中途切换账号，停止后续上传和发送",async()=>{
  // LOCAL_MODULE_E2E
  mode="public";
  await panel.locator("#interval").fill("3");
  await draft(topic+"\n"+other);
  await publish();
  await expect.poll(()=>posts.length,{timeout:9000}).toBe(1);
  mode="switched";
  await expect(panel.locator("[data-status=paused]")).toContainText("账号",{timeout:9000});
  expect(posts).toHaveLength(1);
});

const ownPost = "https://weibo.com/1234567890/RwABc1234";
const accountNav = '<nav><a href="/u/1234567890">我的账号</a></nav>';
function feedPost(body: string, url = ownPost) {
  const uid = new URL(url).pathname.split("/")[1];
  return `<article><header><a href="/u/${uid}">作者</a><a href="${url}">刚刚</a></header>
    <div class="detail_wbtext_X">${body}</div></article>`;
}

test("微博铺货发送后自动核对未登录超话中的新原帖，重启和导出保留核对结果",async({},info)=>{
  // LOCAL_MODULE_E2E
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
