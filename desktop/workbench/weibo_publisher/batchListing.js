import { collage } from "./collage.js";
import { listingDescription } from "./listingDescription.js";
import { targets } from "./materials.js";
import { enqueue, load } from "./queue.js";

import { priceRule, quotedPrice, publicFacts } from "./listingDraft.js";
export { salePrice, checkMarkup, validatePricing, publicFacts } from "./listingDraft.js";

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
