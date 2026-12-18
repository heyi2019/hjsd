import { defaults, limits, usage } from "./publishLimits.js";
import { confirmAction } from "./confirmation.js";
import { bookSchedule, cancelSchedule, runSchedule, scheduleLabel, scheduleState } from "./publishSchedule.js";
import { openPostEditor } from "./postEditor.js";
import { salePrice, publicFacts } from "./batchListing.js";
import { syncLibrary } from "./descriptionLibrary.js";
import { listingDescription } from "./listingDescription.js";
import { gameScreens } from "./screenshotFilter.js";
import { bindLogin } from "./merchantLogin.js";
import { bindSharedProducts } from "./erpProducts.js";
import { bindProducts } from "./productManagement.js";
import { catalogRows, checkInternalText, productPatch, productPhotos, removeProduct } from "./productCatalog.js";
import { acknowledgePrice, syncProducts } from "./merchantSync.js";
import { bindCollectionSettings } from "./collectionSettings.js";
import { bindCollection, originals as capturedPhotos } from "./merchantCollection.js";
import { collage } from "./collage.js";
import { collectDetail, targets, description, ledger } from "./materials.js";
import { setSharedCapture, load, enqueue, execute, lookup, resolve, pictures, pending, jobLabel, manuallyMarked, needsReview } from "./queue.js";

const $ = id => document.getElementById(id);
$("version").textContent += " · v"+chrome.runtime.getManifest().version;
const value = id => $(id).value.trim();
const notice = text => { $("notice").textContent = text; };
const element = (tag, text) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
};
let busy = false;
let initializing = true;
let stop = false;
const limit = 20;
const source = Number(new URL(location.href).searchParams.get("source"));
const scheduled = new URL(location.href).searchParams.get("scheduled");
let reservation;
let originals;
let images = [];
let generatedFor = "";
let session = 0;
let shared;
let editingVersion;
export function connectSharedProducts(port) {
  if (shared || !productsView) return;
  shared = bindSharedProducts(port, () => {
    if (!busy && !initializing) return render();
  });
  setSharedCapture(shared.capture);
}
const productsView = $("catalog") && bindProducts({
  acknowledge: (goods,alertId) => action(()=>shared ? shared.read(goods,alertId) : acknowledgePrice(goods,alertId)),
  syncProducts: () => action(()=>syncProducts({pages:Number(value("pages")),stopped:()=>stop,notice})),
  stopProductSync: () => { stop = true; notice("正在停止同步…"); },
  edit: goods => action(() => openProduct(goods)),
  back: () => action(async () => {
    if (dirty && !await confirmAction("返回列表将放弃未保存的资料和配图，继续？","放弃更改",{danger:true})) return;
    clearDraft((await load()).next);
    notice("");
  }),
  remove: record => action(async () => {
    if (!await confirmAction("移除 "+record.code+" 的本机档案和档案配图？未保存的编辑也将丢失。采集原图、队列和发布记录保留。","确认移除",{danger:true})) return;
    await removeProduct(record);
    clearDraft((await load()).next);
    return "已移除本机档案。关联的采集和发布记录仍会显示在列表中。";
  }),
  save: () => action(async () => {
    const snapshot = await load();
    const archive = productArchive();
    await shared?.check(archive.record.goods,editingVersion);
    await chrome.storage.local.set(productPatch(snapshot, archive));
    clearDraft((await load()).next);
    return archive.record.code+" 已保存到本机，已有发布任务保持不变。";
  }),
});
let dirty = false;
if (productsView) $("editor").addEventListener("input", event => {
  if (!event.target.closest("#targetTools")) dirty = true;
});

let displayedJobs = [];
const lookups = new Map();
let displayDay;
const policy = () => limits(value("interval"),value("daily"));
function refreshQuota() {
  const {used,day} = usage(displayedJobs);
  displayDay = day;
  try {
    const {daily} = policy();
    $("usage").textContent = "今日已用 "+used+" / "+daily+(used>=daily?" · 已达上限":"");
    if (used>=daily) $("publish").disabled = true;
  } catch (error) {
    $("usage").textContent = error.message;
    $("publish").disabled = true;
  }
}
for (const id of Object.keys(defaults)) {
  $(id).onchange = async () => {
    try {
      policy();
      await chrome.storage.local.set({[id]:value(id)});
    } catch (error) { notice(error.message); }
    controls();
  };
}
setInterval(()=>{ if (displayDay!==new Date().toDateString()) controls(); },1000);

function controls() {
  for (const id of ["draft","merchantTools","collectionTools","loginTools","collected","targetTools","editTools"]) $(id).disabled = busy || initializing;
  $("export").disabled = busy || initializing;
  $("stop").disabled = !busy || !$("stop").dataset.running;
  for (const id of ["publish", "preview"]) {
    $(id).disabled = initializing || busy || !!reservation || !displayedJobs.some(pending);
  }
  $("limits").disabled = busy || initializing || !!reservation;
  $("scheduleTools").disabled = busy || initializing || !!reservation;
  $("book").disabled = !displayedJobs.some(job=>job.status==="ready");
  $("cancelSchedule").disabled = busy || initializing;
  refreshQuota();
  for (const button of document.querySelectorAll("#jobs button, #history button")) button.disabled = busy || initializing;
  productsView?.controls(busy || initializing);
}

async function action(fn, running = false, waitForLock = false) {
  if (busy || initializing) return;
  busy = true;
  stop = false;
  session++;
  $("stop").dataset.running = running ? "yes" : "";
  controls();
  try {
    await navigator.locks.request("weibo-queue", { ifAvailable: !waitForLock }, async lock => {
      if (!lock) throw new Error("另一个铺货页面正在处理任务，请稍后重试。");
      const message = await fn();
      if (message) notice(message);
    });
  } catch (error) {
    notice(error.message);
  } finally {
    try { await render(); } catch (error) { notice(error.message); }
    busy = false;
    controls();
  }
}

function draw() {
  $("images").replaceChildren();
  images.forEach((item, i) => {
    const button = element("button");
    const image = element("img");
    image.src = item.src;
    image.alt = "配图 " + (i + 1);
    button.append(image);
    button.setAttribute("aria-pressed", item.selected);
    button.onclick = () => {
      item.selected = !item.selected;
      dirty = true;
      draw();
    };
    $("images").append(button);
  });
  $("merge").hidden = images.length < 2;
  $("mergeChosen").hidden = images.filter(i=>i.selected).length < 2 || images.every(i=>i.selected);
  for (const id of ["zoom","restore","saveCollage"]) $(id).hidden = !originals;
  $("pick").textContent = originals ? "补充原图" : "添加图片";
  $("count").textContent = "已选 " + images.filter(i => i.selected).length + " / " + images.length;
}

async function merge(selected) {
    const items = selected ? images.filter(i=>i.selected) : images;
    if (items.length<2) throw new Error("至少选择两张图片。");
    notice("正在本机拼接 "+items.length+" 张截图…");
    const src = await collage(items);
    dirty = true;
    originals = images;
    images = [{src,selected:true}];
    draw();
    return "已将 "+items.length+" 张截图拼成一张。请查看大图，确认清晰度和隐私。";
}
$("merge").onclick = () => action(()=>merge(false));
$("mergeChosen").onclick = () => action(()=>merge(true));
$("restore").onclick = () => {
  dirty = true;
  images = originals;
  originals = undefined;
  draw();
  notice("已还原原图和之前的选择。");
};
$("saveCollage").onclick = () => action(async () => {
  const name = /^\d{1,18}$/.test(value("goods")) ? value("goods") : "商品";
  await download(images[0].src,name+"-拼图.jpg");
  return "已请求下载拼图。";
});
const viewer = $("viewer");
const viewerImage = viewer.querySelector("img");
const viewerTitle = $("viewerTitle");
function showPicture(src, label) {
  viewerTitle.textContent = label;
  viewerImage.alt = label;
  viewerImage.src = src;
  viewer.showModal();
  viewer.scrollTo(0,0);
}
$("zoom").onclick = () => showPicture(images[0].src, "拼图预览");
$("dismiss").onclick = () => viewer.close();
viewer.onclose = () => {
  if (!viewer.open) viewerImage.removeAttribute("src");
};

function productArchive() {
  // 只保存编辑字段和配图。超话、同步选项、密钥与登录信息均不在档案里。
  return productsView.archive({
    code:value("code").toUpperCase(), goods:value("goods"), price:value("price"),
    facts:value("facts"), copy:value("copy"), generatedFor,
  }, {images, originals});
}

function clearDraft(next) {
  editingVersion = undefined;
  $("sync").checked = false;
  $("code").value = next;
  for (const key of ["facts","price","goods","copy"]) $(key).value = "";
  generatedFor = "";
  images = [];
  originals = undefined;
  dirty = false;
  draw();
  productsView?.close();
}

function reviewFacts(capture) {
  if (!capture?.facts) return "";
  try { return publicFacts(capture); }
  catch { return ""; }
}

async function openProduct(goods, capturePhotos) {
  if (dirty && !await confirmAction("载入商品 "+(goods || "")+" 将替换当前未保存的草稿和配图，继续？","替换草稿",{danger:true})) return;
  const {jobs, products, next} = await load();
  const {collected=[]} = await chrome.storage.local.get("collected");
  const version = goods && await shared?.open(goods);
  const rows = shared?.catalog(collected,products) || {collected,products};
  const row = goods && catalogRows(rows.collected, jobs, rows.products).find(item => item.goods === goods);
  if (goods && !row) throw new Error("商品已移除，请刷新列表。");
  const {saved, capture, tasks=[]} = row || {};
  const job = tasks.at(-1);
  const price = saved?.price ?? job?.price ?? (capture ? salePrice(capture,collectionSettings.pricing()) : "");
  // 已审核的选图优先，防止重新载入后把排除的截图选回来。
  let photos;
  if (saved && !saved.remoteArchive) photos = await productPhotos(saved);
  else {
    const sources = capturePhotos || (job?.count ? await pictures(job) : capture?.count ? await capturedPhotos(capture) : []);
    photos = {images:sources.map((src,i) => ({src,selected:i<limit}))};
  }
  editingVersion = version;
  $("goods").value = goods || "";
  $("code").value = row?.code || next;
  $("price").value = price;
  $("facts").value = saved?.facts ?? job?.facts ?? reviewFacts(capture);
  $("copy").value = saved?.copy ?? job?.copy ?? "";
  $("sync").checked = false;
  generatedFor = saved?.generatedFor || "";
  images = photos.images;
  originals = photos.originals;
  dirty = !saved && !!capturePhotos;
  draw();
  productsView.open(row);
  notice("");
  const messages = [];
  if (new Set(tasks.map(task=>task.code)).size > 1) messages.push("历史任务有多个编码，当前使用最近一次入队的编码。");
  if (capturePhotos && saved) messages.push("已载入本机档案，保留上次的选图。");
  else if (capturePhotos) messages.push("已载入 "+goods+"，请核对公开资料、配图和售价。");
  if (!value("facts") && capture?.facts) messages.push("采集文本可能含内部信息，请手填公开资料。");
  if (!saved && !job && images.length>1 && $("autoMerge").checked) messages.push(await merge(false));
  return messages.join(" ")+(capture?.error||"");
}

async function review(row, photos, {jobs,next}) {
  if (productsView) return openProduct(row.goods, photos);
  if ((images.length || ["goods","price","facts","copy"].some(id=>value(id))) &&
      !(await confirmAction("载入商品 "+row.goods+" 将替换当前未入队的草稿和配图，继续？","替换草稿",{danger:true}))) return;
  const price = salePrice(row,collectionSettings.pricing());
  $("goods").value = row.goods;
  $("facts").value = reviewFacts(row);
  $("price").value = price;
  $("copy").value = "";
  $("code").value = jobs.find(j=>j.goods===row.goods)?.code || next;
  $("sync").checked = false;
  generatedFor = "";
  originals = undefined;
  images = photos.map((src,i)=>({src,selected:i<limit}));
  draw();
  $("draft").scrollIntoView({block:"start"});
  if (photos.length>1 && $("autoMerge").checked) return (await merge(false))+(row.error||"");
  return "已载入 "+row.goods+"，请核对公开资料、配图和售价。"+(row.error||"");
}
bindLogin(action);
const collectionSettings = bindCollectionSettings(notice);
const renderCollection = bindCollection({
  source,action,notice,review,download,settings:collectionSettings.read,
  onProducts(collected,jobs,products) {
    if (!productsView) return;
    $("showCollected").hidden = !collected.length;
    const rows = shared?.catalog(collected,products) || {collected,products};
    productsView.render(rows.collected,jobs,rows.products);
    productsView.controls(busy || initializing);
  },
});
$("showCollected").onclick = () => {
  if (!productsView.showCollectedProducts()) notice("当前有商品正在编辑，请先保存或返回列表。");
};

function fields() {
  const code = value("code").toUpperCase();
  const goods = value("goods");
  const price = value("price");
  const facts = value("facts");
  if (!/^[A-Z]{1,10}\d{1,12}$/.test(code)) throw new Error("我方编号请使用字母加数字，例如 YYW566。");
  if (!/^\d{1,18}$/.test(goods)) throw new Error("请填写数字商品编号。");
  if (!/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(price) || !/[1-9]/.test(price))
    throw new Error("请填写大于零的发布售价，最多两位小数。");
  if (!facts) throw new Error("请填写可公开的商品资料。");
  return { code, goods, price, facts };
}

const wangzheTopic = "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586";
$("wangzhe").onclick = () => {
  const list = value("topics").split(/\s+/).filter(Boolean);
  if (!list.includes(wangzheTopic)) list.push(wangzheTopic);
  $("topics").value = list.join("\n");
};
$("pick").onclick = () => $("files").click();
$("files").onchange = () => action(async () => {
  const files = [...$("files").files];
  $("files").value = "";
  if (!files.length) return;
  dirty = true;
  if (originals) {
    images = originals;
    originals = undefined;
    draw();
  }
  for (const file of files) {
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 5 * 1024 * 1024)
      throw new Error("请选择每张不超过 5 MB 的 JPG 或 PNG 图片。");
    const src = await new Promise((done, reject) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const photo = new Image();
    photo.src = src;
    await photo.decode();
    images.push({ src, selected: true });
    draw();
  }
  if (images.length>1 && $("autoMerge").checked) return merge(false);
});
$("generate").onclick = () => action(async () => {
  const data = fields();
  const key = value("key");
  const long = $("longCopy").checked;
  notice("正在整理商品资料…");
  const token = session;
  const { descriptionLibrary, products=[] } = await chrome.storage.local.get(["descriptionLibrary","products"]);
  const internal = productsView ? productArchive().record : products.find(record=>record.goods===data.goods);
  checkInternalText(data.facts, internal);
  const result = long ? await listingDescription({...data,key},descriptionLibrary?.samples)
    : {copy:await description({...data,key}),source:"短版"};
  if (token!==session || long!==$("longCopy").checked || JSON.stringify(fields())!==JSON.stringify(data))
    throw new Error("资料已变更，请重新生成文案。");
  checkInternalText(result.copy, internal);
  dirty = true;
  $("copy").value = result.copy;
  generatedFor = JSON.stringify(data);
  return result.source+" · 请核对文案、图片内容和超话地址。";
});
$("add").onclick = () => action(async () => {
  const data = fields();
  if (generatedFor && generatedFor !== JSON.stringify(data)) throw new Error("资料已变更，请重新生成文案。");
  const copy = value("copy");
  const chosen = images.filter(i => i.selected).map(i => i.src);
  if (!chosen.length || chosen.length > limit) throw new Error("请选择 1 至 20 张配图。");
  await shared?.check(data.goods,editingVersion);
  const count = await enqueue({ ...data, copy, sync: $('sync').checked }, targets(value("topics")), chosen,
    productsView ? productArchive() : undefined);
  clearDraft((await load()).next);
  return "新增 " + count + " 条待发布任务。相同商品和超话自动去重。";
});
$("stop").onclick = () => { stop = true; notice("正在暂停，已点击发布的任务将等候结果。"); };
$("editPost").onclick = () => action(()=>openPostEditor(value("editUrl")));
$("book").onclick = () => action(()=>bookSchedule(value("when"),policy(),notice));
$("cancelSchedule").onclick = () => {
  const id = reservation?.id;
  if (id) action(()=>cancelSchedule(id));
};
for (const id of ["preview","publish"]) {
  $(id).onclick = () => action(async () => {
    if ((await scheduleState()).weiboSchedule) throw new Error("当前有预约，请先取消预约。");
    return execute(id === "preview", () => stop, render, id==="preview" ? null : policy(), notice);
  }, true);
}

async function download(url, filename) {
  await chrome.downloads.download({ url, filename: "宜游轩微博/" + filename, conflictAction: "uniquify" });
}

$("export").onclick = () => action(async () => {
  const { jobs } = await load();
  const data = ledger(jobs.map(j => [j.created,j.code,j.goods,j.price,j.url,j.copy,j.count,jobLabel(j),j.updated,j.sync ? "是" : "否",j.postUrl || "",
    j.verification?.message || "", j.verification?.url || "", j.verification ? new Date(j.verification.checkedAt).toLocaleString("zh-CN") : ""]));
  await download("data:text/csv;charset=utf-8," + encodeURIComponent(data), "微博台账.csv");
  return "已请求下载台账，可用 WPS 打开。";
});

let revision = 0;
async function render() {
  const current = ++revision;
  const [{jobs,next,products},{collected=[]},{weiboSchedule,scheduleReport}] =
    await Promise.all([load(),chrome.storage.local.get("collected"),scheduleState()]);
  if (current !== revision) return;
  reservation = weiboSchedule;
  $("scheduleBar").hidden = !reservation && !scheduleReport;
  $("cancelSchedule").hidden = !reservation;
  $("timing").hidden = !!reservation;
  $("publishHelp").hidden = $("nextJob").hidden = !!reservation;
  $("scheduleStatus").replaceChildren();
  if (reservation) {
    $("scheduleStatus").append(element("strong","已预约 "+scheduleLabel(reservation)),
      element("small",reservation.sharedGoods?.length ? "请保持 ERP 微博铺货页已连接，并保持电脑唤醒。" : "可关助手页，请保持浏览器运行和电脑唤醒。"));
  } else $("scheduleStatus").textContent = scheduleReport || "";
  displayedJobs = jobs;
  const first = jobs.find(pending);
  const checks = jobs.filter(j=>j.status==="unknown" || j.status==="duplicate").length;
  $("nextJob").textContent = (first ? "下一条可处理任务为 "+first.code+"。" : "暂无可处理任务。")+
    (checks ? "另有 "+checks+" 条待核对，预填和发布都会跳过。" : "");
  if ((!productsView || $("editor").hidden) && !images.length && !["goods","copy","facts","price"].some(id=>value(id)) && [...jobs,...products].some(j=>j.code===value("code")))
    $("code").value = next;
  renderCollection(collected,jobs,products);
  $("jobs").replaceChildren();
  if (productsView) {
    const sent = jobs.filter(job => job.status === "sent").length;
    $("history").replaceChildren();
    $("queueCount").textContent = jobs.length - sent;
    $("sentCount").textContent = sent;
    if (!sent) $("history").append(element("p", "暂无发布记录。"));
  }
  if (!jobs.some(job=>!productsView || job.status!=="sent")) $("jobs").append(element("p", "暂无任务。加入队列后可预填第一条，检查微博发帖窗口。"));
  for (const job of jobs) {
    const row = element("article");
    row.dataset.status = job.status;
    const booked = reservation?.ids.includes(job.id);
    row.append(element("strong", job.code + "　¥" + job.price + "　·　" + (booked ? "已预约" : jobLabel(job))));
    row.append(element("div", job.sync ? "超话并同步到个人微博" : "仅发超话"));
    const link = element("a",job.url===wangzheTopic ? "王者荣耀交易超话 ↗" : job.url);
    link.href = job.url;
    link.target = "_blank";
    link.rel = "noopener";
    const line = element("div");
    line.append(link);
    row.append(line);
    if (manuallyMarked(job)) row.append(element("p", "仅人工确认，助手未取得微博成功回执。若标记有误，可撤回到待核对。"));
    else if (job.status==="sent" && !job.postUrl && !job.verification) row.append(element("p", "微博页面曾提示发送成功，超话是否展示需另行核实。"));
    else if (job.message) row.append(element("p", job.message));
    const match = lookups.get(job.id);
    if (match && (job.postUrl || match.status!==job.status || match.updated!==job.updated)) lookups.delete(job.id);
    const result = job.verification || lookups.get(job.id);
    const postUrl = job.postUrl || result?.url;
    if (result) row.append(element("p",result.message+(result.checkedAt ? " · "+new Date(result.checkedAt).toLocaleString("zh-CN") : "")));
    if (postUrl) {
      const post = element("a",job.postUrl ? "查看已核实原帖" : "查看匹配原帖");
      post.href = postUrl;
      post.target = "_blank";
      post.rel = "noopener noreferrer";
      row.append(post);
    }
    const detail = element("details");
    detail.append(element("summary", "核对文案与 " + job.count + " 张配图"), element("pre", job.copy));
    const photos = element("div");
    photos.className = "actions";
    detail.append(photos);
    detail.ontoggle = async () => {
      if (!detail.open || photos.childElementCount) return;
      try {
        const saved = await pictures(job);
        if (!detail.isConnected || !detail.open || photos.childElementCount) return;
        for (const [index,src] of saved.entries()) {
          const label = job.code + " 配图 " + (index+1) + " / " + saved.length;
          const button = element("button");
          button.type = "button";
          button.title = "查看大图";
          button.setAttribute("aria-haspopup","dialog");
          button.disabled = busy || initializing;
          button.onclick = () => showPicture(src, label);
          const img = element("img");
          img.alt = label;
          img.src = src;
          button.append(img);
          photos.append(button);
        }
      } catch (error) { notice(error.message); }
    };
    const actions = element("div");
    actions.className = "actions";
    const add = (text, fn) => {
      const button = element("button", text);
      button.onclick = () => action(fn);
      actions.append(button);
    };
    add("下载配图", async () => {
      const sources = await pictures(job);
      for (const [i, src] of sources.entries()) {
        await download(src, job.code + "/" + String(i+1).padStart(2,"0") + (src.startsWith("data:image/png") ? ".png" : ".jpg"));
      }
      return "已请求按编号下载配图。";
    });
    if (pending(job) && !booked) add("移除", async () => {
      if ((await scheduleState()).weiboSchedule?.ids.includes(job.id)) throw new Error("请先取消预约。");
      if (await confirmAction("移除此条任务？","移除任务",{danger:true})) await resolve(job.id, "remove");
    });
    if (!pending(job) && !job.postUrl) add("查找超话原帖", async () => {
      lookups.delete(job.id);
      const found = await lookup(job.id);
      if (found.status!=="sent") lookups.set(job.id,found);
      return job.code+" · "+found.message;
    });
    if (job.status==="sent" && postUrl) add("编辑微博", async () => {
      const current = (await load()).jobs.find(j=>j.id===job.id);
      if (current?.status!=="sent" || (current.postUrl || current.verification?.url)!==postUrl)
        throw new Error("原帖链接已变化，请重新核对。");
      return openPostEditor(postUrl,current);
    });
    if (job.status==="sent" && postUrl) add(job.postUrl ? "移除核实链接" : "保存核实链接", async () => {
      const question = job.postUrl ? "仅移除本机链接，保留发送记录？" : "已打开原帖并核实作者、发布时间和图文？";
      if (await confirmAction(job.code+" · "+question+"\n"+postUrl,job.postUrl ? "移除链接" : "保存链接"))
        return resolve(job.id,job.postUrl ? "detach" : "attach",postUrl);
    });
    if (manuallyMarked(job)) add("撤回人工标记", async () => {
      if (await confirmAction("将 "+job.code+" 改为待核对？原图、文案和原日期额度保留，不会上传或重发。","撤回人工标记"))
        return resolve(job.id,"review");
    });
    if (needsReview(job)) {
      add("已核实发出", async () => {
        const evidence = result?.url ? "请打开并核对原帖，确认后将保存链接 "+result.url+"\n" : "";
        if (await confirmAction(evidence+"已核实 "+job.code+"（商品 "+job.goods+"）实际发出？此操作只记录人工确认，不会发送。仅看到编辑框或预填内容时请取消。","标记已发"))
          return resolve(job.id, "sent", result?.url);
      });
      add("未发，恢复任务", async () => {
        if (await confirmAction("请核对超话发帖记录并关闭旧草稿。确认 "+job.code+" 没有发出且不在审核中？恢复后将参与下一批发布。","恢复任务"))
          return resolve(job.id, "ready");
      });
    }
    row.append(detail, actions);
    $(productsView && job.status==="sent" ? "history" : "jobs").append(row);
  }
  controls();
}

async function showLibrary() {
  const {descriptionLibrary:lib} = await chrome.storage.local.get("descriptionLibrary");
  $("library").textContent = lib ? "已同步 "+lib.samples.length+" 条启用样本 · "+new Date(lib.updated).toLocaleString("zh-CN") : "尚未同步学习库 · 使用内置案例 001";
}

async function start() {
  await showLibrary();
  const token = session;
  const settings = await chrome.storage.local.get(defaults);
  for (const id of Object.keys(defaults)) $(id).value = settings[id];
  await collectionSettings.initialize();
  const { next, topics } = await load();
  if (token !== session) return;
  $("code").value = next;
  $("topics").value = topics;
  await render();
  const tabId = source;
  if (!tabId) return;
  history.replaceState(null, "", "panel.html");
  const tab = await chrome.tabs.get(tabId);
  if (/#\/workbench\/artwork\/describe\/samples\/?(?:\?|$)/.test(tab.url || "")) {
    notice("正在同步 AI 描述学习库，请保持学习库在前台…");
    try {
      await navigator.locks.request("weibo-library", {ifAvailable:true}, async lock=>{
        if (!lock) throw new Error("另一个面板正在同步学习库。");
        await syncLibrary(tabId);
      });
      await showLibrary();
      notice("AI 描述学习库同步成功。"+$("library").textContent);
    } catch (error) {
      notice("同步失败，未替换已有规则。"+error.message);
    } finally {
      const current = await chrome.tabs.getCurrent();
      if (current && (await chrome.tabs.get(tabId).catch(()=>null))?.active)
        await chrome.tabs.update(current.id,{active:true});
    }
    return;
  }
  if (tab.url?.startsWith("https://kejinlianmeng.com/"))
    return notice("已连接氪金联盟，请在号库提号中完成筛选后点击「只采集」或「采集并入队」。");
  notice("正在读取当前详情页…");
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: collectDetail });
  if (token !== session) return;
  const data = result?.result;
  if (!data) return notice("未识别到账号详情。请在 AI 找号展开详情后点扩展，或手动填写。");
  $("goods").value = data.goods;
  $("facts").value = data.facts;
  const photos = await gameScreens(data.images);
  if (token !== session) return;
  images = photos.map((src,i) => ({ src, selected: i<limit }));
  draw();
  const message = images.length>1 && $("autoMerge").checked ? await merge(false) : "请核对售价和图片。";
  notice("商品 " + data.goods + " · 过滤 "+(data.images.length-photos.length)+" 张。"+
    (photos.length ? message : "未识别到游戏截图，请核对或手动补图。")+(data.missed ? data.missed + " 张图片无法读取，请手动补选。" : ""));
}
chrome.storage.onChanged.addListener(changes => {
  if (changes.products || changes.collected) shared?.changed();
  if (changes.descriptionLibrary) showLibrary();
  for (const id of Object.keys(defaults)) {
    if (changes[id] && document.activeElement!==$(id)) {
      $(id).value = changes[id].newValue ?? defaults[id];
      controls();
    }
  }
  if ((changes.jobs || changes.products || changes.collected || changes.weiboSchedule || changes.scheduleReport) && !busy)
    render().catch(error=>notice(error.message));
});
controls();
if (scheduled) history.replaceState(null,"","panel.html");
start().then(async()=>{
  if (!scheduled) return;
  initializing = false;
  await action(()=>runSchedule(scheduled,()=>stop,render,notice),true,true);
}).catch(error => notice("请手动录入或重新打开详情页。" + error.message)).finally(() => { initializing = false; controls(); });
