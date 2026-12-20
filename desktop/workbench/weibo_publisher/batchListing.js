import { collage } from "./collage.js";
import { listingDescription } from "./listingDescription.js";
import { targets } from "./materials.js";
import { enqueue, load } from "./queue.js";

function hundredths(value) {
  const [whole, digits = ""] = value.split(".");
  return BigInt(whole + digits.padEnd(2,"0"));
}

function rate(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,3})(\.\d{1,2})?$/.test(value))
    throw new Error("加价比例请填 0 至 9999.99，最多两位小数。");
  return hundredths(value);
}

function amount(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(value))
    throw new Error(label+"请填 0 至 999999999.99，最多两位小数。");
  return hundredths(value);
}

// 价格用分、比例用基点，算出最终售价后只舍入一次。
const withRate = (cost,markup) => (cost*(10000n+markup)+5000n)/10000n;

// 每批开始时校验并固定规则，避免其他窗口改价影响正在处理的商品。
function priceRule(pricing) {
  const config = typeof pricing === "string" ? {mode:"percent",markup:pricing} : pricing;
  if (config?.mode === "fixed") {
    const extra = amount(config.fixed,"固定加价");
    return cost => cost + extra;
  }
  if (config?.mode === "percent") {
    const markup = rate(config.markup);
    return cost => withRate(cost,markup);
  }
  if (config?.mode !== "tiers") throw new Error("请选择有效的微博定价方式。");
  if (!Array.isArray(config.tiers) || !config.tiers.length || config.tiers.length>12)
    throw new Error("分段加价请填写 1 至 12 档。");
  const tiers = [];
  for (const tier of config.tiers) {
    const min = amount(tier?.min,"分段起点");
    if (!tiers.length && min !== 0n) throw new Error("分段加价的第一档起点必须是 0。");
    if (tiers.length && min <= tiers.at(-1).min) throw new Error("分段起点必须严格递增。");
    tiers.push({min,markup:rate(tier.rate)});
  }
  return cost => withRate(cost,tiers.findLast(tier => cost >= tier.min).markup);
}

export function validatePricing(pricing) {
  priceRule(pricing);
  return pricing;
}
export { validatePricing as checkMarkup };

function quotedPrice(row, calculate) {
  if (!row.warehouse || !row.discounted || typeof row.cost !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(row.cost)) return "";
  const cost = hundredths(row.cost);
  if (!cost) return "";
  const cents = calculate(cost);
  if (!cents || cents>99999999999n) return "";
  return String(cents/100n)+"."+String(cents%100n).padStart(2,"0");
}

export function salePrice(row, markup) {
  return quotedPrice(row,priceRule(markup));
}

// 只取后台标题中可识别的游戏属性，去掉商户前缀、货号、广告和未识别分组。
const sections = new Map([
  ["荣耀典藏","典藏"],["无双皮肤","无双"],["珍品无双","珍品无双"],
  ["传说皮肤","传说"],["珍品传说","珍品传说"],["星元皮肤","配置"],
  ["英雄全皮","英雄"],["金标","英雄"],["天幕","装扮"],["限定皮肤","配置"]
]);
export function publicFacts(row) {
  const title = row.title || "";
  let facts = row.facts || "";
  const split = title.search(/【[^【】\n]{1,12}】\s*[:：]/);
  if (split>=0) {
    const head = title.slice(0,split);
    const vip = head.match(/贵族(10|[1-9])(?!\d)/)?.[1];
    const counts = head.match(/\d+(?:英雄|皮肤|典藏|珍品无双|无双|珍品传说|传说)/g) || [];
    if (!counts.length) throw new Error("标题缺少游戏属性，请载入审核。");
    const parts = [row.game?.replace(/\/默认服$/,""),vip && "V"+vip,head.includes("无二次") && "无二次",...counts];
    for (const [,label,body] of title.slice(split).matchAll(/【([^【】\n]+)】\s*[:：]\s*([^【\n]*)/g)) {
      const group = sections.get(label);
      if (!group) continue;
      const items = body.split(/[，,、]/).map(s=>s.trim()).filter(Boolean)
        .map(s=>s.replace(/^([\u4e00-\u9fff]{1,8})-(.+)$/,"$2（$1）"));
      if (items.length) parts.push("【"+group+"】"+items.join("、"));
    }
    facts = parts.filter(Boolean).join(" ");
  }
  if (!facts.trim() || /密码|联系|营地|提货价|售价|原价|店长|编号|货号|手机号|微信号|[¥￥@]|\d{7,}|[a-z]{2,}\d{4,}|[0-9]元|https?:/i.test(facts)
      || (row.camp && facts.includes(row.camp)))
    throw new Error("公开资料缺失或可能含隐私、价格、商户信息，请载入审核。");
  return facts;
}

export async function batchWriter({markup,topics,stopped,notice,originals}) {
  const calculate = priceRule(markup);
  const urls = targets(topics);
  const {descriptionLibrary} = await chrome.storage.local.get("descriptionLibrary");
  return async row => {
    const {jobs,next:code,products} = await load();
    const goods = row.goods;
    if (jobs.some(job=>job.goods===goods)) return 0;
    if (products.some(product=>product.goods===goods))
      throw new Error("已有手动保存的商品，请从商品管理核对后入队。");
    if (!/^\d{1,18}$/.test(goods) || !/^[A-Z]{1,10}\d{1,12}$/.test(code))
      throw new Error("请核对商品及我方编号。");
    const price = quotedPrice(row,calculate);
    if (!price) throw new Error("缺少有效的折后提货价或售价超出范围，请重新采集或手动核价。");
    if (!row.count || row.count+row.filtered!==row.total) throw new Error("截图不完整，请重新采集。");
    notice("正在整理 "+goods+" · 生成文案并拼接 "+row.count+" 张截图");
    const facts = publicFacts(row);
    const draft = {goods,code,price,facts,sync:false};
    const {copy} = await listingDescription(draft,descriptionLibrary?.samples);
    const sources = await originals(row);
    if (stopped()) return 0;
    const image = sources.length===1 ? sources[0] : await collage(sources.map(src=>({src})));
    if (stopped()) return 0;
    return enqueue({...draft,copy},urls,[image]);
  };
}
