import { merchantSync } from "./merchantSync.js";
import { shelfStatus, unavailable } from "./merchantSnapshot.js";
import { collectionFilter } from "./chrome/collectionFilters.js";
import { batchWriter } from "./batchListing.js";
import { confirmAction } from "./confirmation.js";
import { gameScreens } from "./screenshotFilter.js";
import { scanMerchant } from "./merchantList.js";
import { detailFor, fetchPhoto, MerchantLoginError } from "./merchantDetail.js";
import { load } from "./queue.js";

const db = chrome.storage.local;
const $ = id => document.getElementById(id);
const records = async () => (await db.get("collected")).collected || [];
const key = (row,i) => "shot:"+row.goods+":"+i;
const listKeys = row => Array.from({length:row.count},(_,i)=>key(row,i));
const eventButton = (text,handler) => {
  const button = document.createElement("button");
  button.textContent = text;
  button.onclick = handler;
  return button;
};

async function capture(row, list, stopped, notice, {detail, fresh} = {}) {
  if (stopped()) return;
  try {
    detail ??= await detailFor(row);
  } catch (error) {
    if (stopped()) return;
    if (fresh && error instanceof MerchantLoginError) throw error;
    row.error = error.message;
    await db.set({collected:list});
    return;
  }
  if (stopped()) return;
  const {facts,urls,listedAt} = detail;
  row.shelfStatus = shelfStatus(detail.status) || row.shelfStatus;
  if (unavailable(row)) {
    row.error = "货源"+row.shelfStatus+"，未下载配图。";
    await db.set({collected:list});
    return;
  }
  if (!row.listedAt && listedAt) row.listedAt = listedAt;
  // 新记录跟随首张有效图片落盘。手动重试有图记录时，整件成功后再替换旧图。
  const old = listKeys(row);
  const staged = {};
  Object.assign(row,{facts,count:0,filtered:0,total:urls.length,error:"采集中断，请重试。"});
  for (const [i,url] of urls.entries()) {
    if (stopped()) return;
    notice("正在采集 "+row.goods+" · 游戏截图 "+(i+1)+" / "+urls.length);
    let src;
    try { src = await fetchPhoto(url); }
    catch { continue; }
    if (stopped()) return;
    if (!src) { row.filtered++; continue; }
    const name = key(row,row.count);
    row.count++;
    // 末图和最终状态一次保存，防止两次写入之间停止而留下错误的中断标记。
    if (old.length || i === urls.length-1) staged[name] = src;
    else await db.set({[name]:src,collected:list});
  }
  if (stopped()) return;
  if (row.count+row.filtered < urls.length) row.error = "截图下载未完成，请重试。";
  else row.error = row.count ? "" : "未识别到游戏截图，请检查商品详情。";
  if (old.length && row.error) return;
  if (!row.error) {
    row.capturedAt = Date.now();
    if (row.warehouse && !row.syncedAt) row.syncedAt = row.capturedAt;
  }
  await db.set({collected:list,...staged});
  if (old.length > row.count) await db.remove(old.slice(row.count));
  return !row.error;
}

export async function originals(row) {
  const sources = [];
  for (const name of listKeys(row)) {
    const src = (await db.get(name))[name];
    if (!src) throw new Error("截图存档缺失，请重新采集。");
    sources.push(src);
  }
  // 旧版采集记录在使用时重新筛选，保留原存档，不改写已确认的发布队列。
  const result = row.filtered === undefined ? await gameScreens(sources) : sources;
  if (!result.length) throw new Error("未识别到游戏截图，请重新采集或手动补图。");
  return result;
}

export async function collectProducts({source, pages, filters, markup, topics, batch=false, existing=false, fresh=false, stopped, notice, render}) {
  if (!Number.isInteger(pages) || pages<1 || pages>10) throw new Error("请选择 1 至 10 页。");
  const check = collectionFilter(filters);
  const write = batch && await batchWriter({markup,topics,stopped,notice,originals});
  const list = await records();
  const {jobs,products} = await load();
  const seen = new Set(jobs.map(row=>row.goods));
  const retries = new Map();
  list.forEach((row,index) => {
    // 旧记录在详情失败时可能尚未写入 count。已有图片或任务的商品始终跳过。
    if (fresh && row.error && !row.count) retries.set(row.goods,index);
    else seen.add(row.goods);
  });
  let added = 0, errors = 0, skipped = 0, excluded = 0, unknown = 0;
  let queued = 0, recovered = 0, syncResult = "";
  async function process(row) {
    if (row.error) { errors++; return; }
    if (!write || stopped()) return;
    delete row.batchError;
    try { queued += await write(row); }
    catch (error) { row.batchError = error.message; errors++; }
    await db.set({collected:list});
  }
  if (existing) {
    for (const row of list) {
      if (stopped()) break;
      if (unavailable(row) || jobs.some(job=>job.goods===row.goods)) { skipped++; continue; }
      const reason = check(row);
      if (reason) {
        if (reason==="unknown") unknown++;
        else excluded++;
        continue;
      }
      await process(row);
    }
  } else {
    notice("正在读取已筛选的后台列表…");
    const sync = merchantSync(list,stopped,notice);
    await scanMerchant(source,pages,stopped,async (rows,page) => {
      if (stopped()) return;
      await sync.observe(rows);
      for (const row of rows) {
        if (stopped()) break;
        if (seen.has(row.goods)) {skipped++;continue;}
        if (unavailable(row) || row.restricted) { excluded++; continue; }
        let detail;
        let reason = check(row);
        if (reason==="unknown" && row.warehouse) {
          if (fresh) seen.add(row.goods);
          notice("正在核对 "+row.goods+" 的上架时间…");
          try {
            detail = await detailFor(row);
            if (stopped()) break;
            row.listedAt = detail.listedAt;
            reason = check(row);
          } catch (error) {
            if (fresh && !stopped() && error instanceof MerchantLoginError) throw error;
            // 单件上架时间无法核实，按时间不明跳过。
          }
          if (stopped()) break;
        }
        if (reason) {
          if (reason==="unknown") unknown++;
          else excluded++;
          continue;
        }
        seen.add(row.goods);
        notice("第 "+page+" 页 · 读取商品 "+row.goods);
        const index = retries.get(row.goods);
        const target = index===undefined ? row : list[index];
        if (index===undefined) list.push(row);
        else {
          if (target.syncIssue==="营地或系统不匹配" || unavailable(target)) { skipped++; continue; }
          // 早期详情失败记录可能只有编号。重新识别同一货源后补齐号库标识和链接。
          if (!target.warehouse) Object.assign(target,row);
          else for (const field of ["game","camp","detail","title"]) if (row[field]) target[field]=row[field];
        }
        if (await capture(target,list,stopped,notice,{detail,fresh})) {
          if (index === undefined) added++;
          else recovered++;
        }
        if (stopped()) break;
        await process(target);
        render?.(list,jobs,products);
      }
    },{fresh});
    if (!stopped()) syncResult = await sync.finish();
  }
  return (stopped()?"已停止":existing?"整理结束":"采集结束")+(existing?"":" · 新增 "+added)+
    (recovered?" · 重试成功 "+recovered:"")+
    (batch?" · 入队 "+queued+" 条":"")+" · 待检查 "+errors+" · 重复跳过 "+skipped+
    (excluded?" · 条件不符 "+excluded:"")+(unknown?" · 上架时间不明 "+unknown:"")+(syncResult?" · "+syncResult:"");
}

export function bindCollection({source,action,notice,review,download,settings,onProducts}) {
  let stop = false;
  const stopped = () => stop;
  const run = fn => action(async () => {
    stop = false;
    $("halt").hidden = false;
    try { return await fn(); }
    finally { $("halt").hidden = true; }
  });
  $("halt").onclick = () => {stop = true; notice("正在停止采集，已读取的资料保留在本机。");};
  $("collect").onclick = () => collect(false);
  $("batch").onclick = () => collect(true);
  $("prepareExisting").onclick = () => collect(true,true);
  const collect = (batch,existing=false) => run(async () => collectProducts({
    source, batch, existing, topics:$("topics").value.trim(), stopped, notice, render,
    ...await settings(batch),
  }));
  function render(list,jobs,products) {
    onProducts(list,jobs,products);
    const area = $("collected");
    area.replaceChildren();
    $("total").textContent = list.length ? "本机 "+list.length+" 件" : "";
    for (const row of list) {
      const item = document.createElement("article");
      item.dataset.collected = row.goods;
      const info = document.createElement("div");
      const name = document.createElement("strong");
      const job = jobs.find(j=>j.goods===row.goods);
      name.textContent = row.goods+"　"+row.game+(row.camp?"　营地 ID "+row.camp:"")+(job?"　已入队 "+job.code:"");
      const values = document.createElement("div");
      values.textContent = (row.listedAt?"上架 "+row.listedAt+"　":"")+"原价 "+(row.original||"—")+(row.discounted?"　折后提货价 ":"　提货价 ")+(row.cost||"—")+"　展示价 "+(row.display||"—")+
        (row.filtered === undefined ? "　旧记录，使用前自动筛选" :
          "　游戏截图 "+row.count+" 张　过滤 "+row.filtered+" 张")+
        (row.total>row.count+row.filtered ? "　未完成 "+(row.total-row.count-row.filtered)+" 张" : "")+
        "　"+(row.error||(!job && row.batchError)||"");
      info.append(name,values);
      item.append(info);
      if (row.count) {
        item.append(eventButton("载入审核",()=>action(async ()=>review(row,await originals(row),await load()))));
        item.append(eventButton("下载原图",()=>action(async ()=>{
          for (const [i,src] of (await originals(row)).entries())
            await download(src,row.goods+"/"+String(i+1).padStart(2,"0")+(src.startsWith("data:image/png")?".png":".jpg"));
          return "已请求按商品编号下载游戏截图。";
        })));
      }
      if (row.error) item.append(eventButton("重试",()=>run(async ()=>{
        const current = await records();
        const target = current.find(r=>r.goods===row.goods);
        if (!target) throw new Error("记录已移除。");
        await capture(target,current,stopped,notice);
        if (stopped()) return "已停止采集。";
        return target.error || "已重新采集 "+row.goods;
      })));
      item.append(eventButton("移除",()=>action(async ()=>{
        if (!(await confirmAction("移除本机采集记录 "+row.goods+" 和采集原图？已加入发布队列的内容不受影响。","移除记录",{danger:true}))) return;
        const current = await records();
        const target = current.find(r=>r.goods===row.goods);
        if (!target) return;
        await db.set({collected:current.filter(r=>r!==target)});
        if (target.count) await db.remove(listKeys(target));
        return "已移除本机采集记录。";
      })));
      area.append(item);
    }
  }
  return render;
}
