import { readMerchantSnapshot, MerchantLoginError } from "./merchantDetail.js";
import { merchantTabs } from "./merchantLogin.js";
import { scanMerchant } from "./merchantList.js";
import { updateSnapshot } from "./merchantSnapshot.js";
import { gameSystem } from "./chrome/collectionFilters.js";

const db = chrome.storage.local;

// 与采集、编辑、入队共用 weibo-queue 锁。仍须核对用户点击时看到的提醒版本。
export async function acknowledgePrice(goods,alertId) {
  const {collected=[]} = await db.get("collected");
  const row = collected.find(item=>item.goods===goods);
  if (!row?.priceAlert || row.priceAlert.id!==alertId)
    throw new Error("该商品的价格提醒已变化，请核对最新记录。");
  delete row.priceAlert;
  await db.set({collected});
}

function sameProduct(old,row) {
  const system = gameSystem(old.game);
  return !(old.camp && row.camp && old.camp!==row.camp) &&
    !(system && gameSystem(row.game) && system!==gameSystem(row.game));
}

// 在本轮采集开始时固定已知编号。页内按编号更新，页外只读原详情，绝不重新下载图片。
export function merchantSync(list,stopped,notice) {
  const known = new Map(list.filter(row=>row.warehouse).map(row=>[row.goods,row]));
  const pending = new Map(known);
  const scanned = new Set();
  const save = () => db.set({collected:list});

  async function observe(rows) {
    let dirty = false;
    for (const row of rows) {
      const old = known.get(row.goods);
      if (!row.warehouse || !old || scanned.has(row.goods)) continue;
      scanned.add(row.goods);
      if (!sameProduct(old,row)) {
        old.syncIssue = "营地或系统不匹配";
        pending.delete(row.goods);
      } else {
        const fields = {...row,status:row.shelfStatus,cost:row.discounted ? row.cost : ""};
        updateSnapshot(old,fields);
        if (!old.syncIssue) pending.delete(row.goods);
        else pending.set(row.goods,{...old,partial:fields});
      }
      dirty = true;
    }
    if (dirty && !stopped()) await save();
  }

  async function finish() {
    let checked = 0;
    for (const [goods,source] of pending) {
      if (stopped()) break;
      const row = known.get(goods);
      notice("正在核对已采集商品 "+(++checked)+" / "+pending.size);
      try {
        const details = await readMerchantSnapshot(row);
        if (stopped()) break;
        const snapshot = {...details};
        // 本轮清晰可见的列表值优先，避免不同页面的旧价来回触发提醒。
        if (source.partial) {
          for (const key of ["original","cost","display","listedAt","status"])
            if (source.partial[key]) snapshot[key] = source.partial[key];
        }
        updateSnapshot(row,snapshot);
      } catch (error) {
        if (stopped()) break;
        if (error instanceof MerchantLoginError) {
          row.syncIssue = "请重新登录";
          await save();
          throw error;
        }
        if (error.code!=="NO_METADATA" || !source.partial)
          row.syncIssue = error.code==="IDENTITY_MISMATCH" ? "商品信息不匹配" : "详情无法确认";
      }
      if (checked%10===0) await save();
    }
    if (checked) await save();
    const issues = [...known.values()].filter(row=>row.syncIssue).length;
    return known.size && !stopped() ? "核对货源 "+known.size+" 件"+(issues?" · 未完全核实 "+issues+" 件":"") : "";
  }
  return {observe,finish};
}

// 在商品管理主动核对时不新建商品。无需号库标签即可核对原详情。
export async function syncProducts({pages,stopped,notice}) {
  const {collected=[]} = await db.get("collected");
  const sync = merchantSync(collected,stopped,notice);
  const tabs = await merchantTabs("/panel");
  if (tabs.length===1) {
    await scanMerchant(tabs[0].id,pages,stopped,sync.observe,{fresh:true});
  }
  const result = await sync.finish();
  return stopped() ? "已停止同步。" : result || "暂无已采集的号库商品。";
}
