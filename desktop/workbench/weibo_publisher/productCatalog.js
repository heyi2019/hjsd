// 商品档案与采集、发布快照分开。图片单独读取，列表刷新不搬运整批长图。
const db = chrome.storage.local;
const imageKey = goods => "productImages:" + goods;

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

function validateProduct({code, goods, price, floorPrice, privatePrice, camp}) {
  if (!/^[A-Z]{1,10}\d{1,12}$/.test(code)) throw new Error("我方编码请使用字母加数字，例如 YYW566。");
  if (!/^\d{1,18}$/.test(goods)) throw new Error("请填写数字商品编号。");
  if (camp && !/^\d{1,18}$/.test(camp)) throw new Error("营地 ID 请填数字。");
  for (const [label, amount] of [["原价", floorPrice], ["挂售价", privatePrice], ["微博售价", price]]) {
    if (amount && (!/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)))
      throw new Error(label+"请填写大于零的金额，最多两位小数。");
  }
}

// 在 weibo-queue 锁内使用最新快照。入队时与任务一次写入，避免只保存了一半。
export function productPatch({products, jobs}, {record, photos}) {
  validateProduct(record);
  const previous = products.find(item => item.goods === record.goods);
  if (previous?.revision !== record.revision)
    throw new Error("该商品已在其他页面保存，请返回列表重新编辑。");
  if ([...jobs,...products].some(item => item.code === record.code && item.goods !== record.goods))
    throw new Error("我方编码已用于其他商品，请修改。");
  const linked = jobs.filter(job => job.goods === record.goods);
  if (linked.length && !linked.some(job => job.code === record.code))
    throw new Error("已有任务的我方编码不能更改，请核对商品编号。");
  const saved = {...record, updatedAt:Date.now(), revision:crypto.randomUUID(), count:photos.images.length};
  return {
    products:[saved, ...products.filter(item => item !== previous)],
    [imageKey(record.goods)]:photos,
  };
}

export async function removeProduct(record) {
  const {products=[]} = await db.get("products");
  const previous = products.find(item => item.goods === record.goods);
  if (!previous || previous.revision !== record.revision)
    throw new Error("档案已变化，请重新打开商品核对。");
  await db.set({products:products.filter(item => item !== previous)});
  await db.remove(imageKey(record.goods));
}

export async function productPhotos(record) {
  const key = imageKey(record.goods);
  const data = (await db.get(key))[key];
  if (!data || data.images?.length !== record.count) throw new Error("商品配图存档不完整，请检查本机存储。");
  return data;
}

export function gameSystem(game) {
  const match = game?.match(/(?:^|\/)\s*(苹果|iOS|安卓|Android)\s*(QQ|微信)区?\s*(?:\/|$)/i);
  return match ? (/苹果|iOS/i.test(match[1]) ? "i" : "a") + (match[2]==="微信" ? "v" : "q") : "";
}

export function catalogRows(collected, jobs, products) {
  const rows = new Map();
  function row(goods) {
    if (!rows.has(goods)) rows.set(goods, {goods, tasks:[]});
    return rows.get(goods);
  }
  for (const product of products) row(product.goods).saved = product;
  for (const capture of collected) row(capture.goods).capture = capture;
  for (const job of jobs) row(job.goods).tasks.push(job);
  return Array.from(rows.values(), item => {
    const {capture, tasks, saved} = item;
    const latest = tasks.at(-1);
    // 保留旧档案字段和人工修订。缺省原价只读卖家原价，不从折后价或展示价反推。
    const original = capture?.original;
    const floorPriceAuto = !saved?.floorPrice || saved.floorPriceAuto===true;
    const valid = typeof original==="string" && /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(original) && /[1-9]/.test(original);
    const floorPrice = floorPriceAuto && valid ? original : saved?.floorPrice || "";
    return {...item, floorPrice, floorPriceAuto, code:saved?.code ?? latest?.code, camp:saved?.camp ?? capture?.camp,
      system:saved?.system ?? gameSystem(capture?.game),
      copy:saved?.copy ?? latest?.copy ?? capture?.title ?? capture?.facts,
      platforms:[...new Set([tasks.length ? "微博" : "", saved?.platform].filter(Boolean))]};
  });
}
