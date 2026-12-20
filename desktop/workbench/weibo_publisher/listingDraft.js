// 单件预览与批量入队共用，不访问浏览器存储。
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
export function priceRule(pricing) {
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

export function quotedPrice(row, calculate) {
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
// 货源会在同一行列出持有数量和道具余额，先排除碎片再识别“318皮”等简写。
export function inventoryHeadline(text) {
  return text.replace(/\d+\s*(?:英雄|皮肤?)\s*碎片/g, " ")
    .replace(/(\d+)\s*皮(?=$|[\s,，、|｜/【-]|[Vv]\d|\d)/g, "$1皮肤");
}

export function publicFacts(row) {
  const title = row.title || "";
  let facts = row.facts || "";
  const split = title.search(/【[^【】\n]{1,12}】\s*[:：]/);
  if (split>=0) {
    const head = inventoryHeadline(title.slice(0,split));
    const vip = head.match(/(?:贵族|[Vv])(10|[1-9])(?!\d)/)?.[1];
    const counts = head.match(/\d+(?:英雄|皮肤|典藏|珍品无双|无双|珍品传说|传说)/g) || [];
    if (!counts.length) throw new Error("标题缺少游戏属性，请载入审核。");
    const parts = [row.game?.replace(/\/默认服$/,""),vip && "V"+vip,head.includes("无二次") && "无二次",...counts,
      head.includes("有社交场景限制") && "有社交场景限制"];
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

export function incrementCode(code) {
  return code.replace(/\d+$/, digits => (BigInt(digits) + 1n).toString().padStart(digits.length, "0"));
}

export function availableCode(next, jobs, products) {
  const taken = new Set([...jobs, ...products].map(item => item.code));
  while (/^[A-Z]{1,10}\d{1,12}$/.test(next) && taken.has(next)) next = incrementCode(next);
  return next;
}

// 商户原始标题可能已经含内部值。生成前（含可选外部模型）和入队前分别检查。
export function checkInternalText(text, record) {
  if (!record) return;
  const body = text.replace(/[\u200b-\u200d\ufeff]/g,"").toLowerCase();
  for (const [key,label] of [["camp","营地 ID"], ["crab","螃蟹编码"], ["peerCode","同行原编码"], ["peer","同行名称"]]) {
    const value = record[key]?.trim().toLowerCase();
    if (!value) continue;
    const found = /^\d+$/.test(value) ? body.split(/\D+/).includes(value) : body.includes(value);
    if (found) throw new Error("请从公开资料和文案中移除"+label+"。");
  }
  if (/原价|挂售价|底价|私域价|私域售价|私域我方售价|同行编码|同行原编码|螃蟹编码|提货价|营地\s*(?:ID|号)/i.test(body))
    throw new Error("公开资料或文案中含有内部信息，请核对。");
}
