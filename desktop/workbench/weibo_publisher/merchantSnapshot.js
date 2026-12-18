// 只解释号库明确给出的状态。时间筛选、未命中某页、链接失效都不能证明已下架。
const states = new Map([
  ["在售", /^(?:在售中?|已上架|上架中?|出售中|销售中|可提号|可交易|正常在售)$/],
  ["已售出", /^(?:已?售出|已售|售罄|交易完成|已成交)$/],
  ["已下架", /^(?:已?下架|已撤销|已撤回|已撤|未上架|待上架|强制下架|已被下架|自动下架|手动下架)$/],
  ["锁定", /^(?:已?锁定中?|锁单中|已锁单)$/],
  ["交易中", /^(?:交易中|交接中|已预订)$/],
  ["待审核", /^(?:待审核|审核中|审核未通过)$/],
  ["已失效", /^(?:已?失效|已过期)$/],
  ["停售", /^(?:已?停售|暂停销售|暂停出售)$/],
  ["冻结", /^(?:已?冻结中?)$/],
]);

export function shelfStatus(text) {
  const status = (text || "").replace(/\s/g,"").replace(/^(?:该)?(?:商品|账号|货源)/,"");
  for (const [label,pattern] of states) if (pattern.test(status)) return label;
  return "";
}

export const unavailable = row => !!row?.shelfStatus && row.shelfStatus!=="在售";

function amount(value) {
  if (typeof value!=="string" || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const [yuan,fen=""] = value.split(".");
  return BigInt(yuan+fen.padEnd(2,"0")) || null;
}

function money(cents) {
  return (cents/100n).toString()+"."+(cents%100n).toString().padStart(2,"0");
}

// 核算拿货成本只用号库明确提供的折后提货价。只有实际变价才记录时间。
export function latestCost(row) {
  return row?.warehouse && row.discounted && amount(row.cost) ? row.cost : "";
}

// 一个商品只占一个未读位置。后续变化替换同字段的上一条，不抹掉其他字段的未读变化。
export function updateSnapshot(row, snapshot) {
  const now = Date.now();
  const status = shelfStatus(snapshot.status);
  let verified = false;
  const changes = new Map(row.priceAlert?.changes.map(change=>[change.label,change]));
  let changed = false;
  for (const [key,label] of [["original","原价"],["cost","折后提货价"],["display","展示价"]]) {
    const after = amount(snapshot[key]);
    if (!after) continue;
    const before = key==="cost" && !row.discounted ? null : amount(row[key]);
    if (before && before!==after) {
      if (key==="cost") row.priceUpdatedAt = now;
      const delta = after>before ? "+"+money(after-before) : "-"+money(before-after);
      changes.set(label,{label,before:money(before),after:money(after),delta});
      changed = true;
    }
    row[key] = snapshot[key];
    if (key==="cost") row.discounted = true;
    verified = true;
  }
  if (status) row.shelfStatus = status;
  if (snapshot.listedAt) row.listedAt = snapshot.listedAt;
  if (changed) row.priceAlert = {id:crypto.randomUUID(),at:now,changes:[...changes.values()]};
  if (verified || status) row.syncedAt = now;
  if (!status) row.syncIssue = "缺少明确状态";
  else if (status==="在售" && !amount(snapshot.cost)) row.syncIssue = "缺少折后提货价";
  else delete row.syncIssue;
}
