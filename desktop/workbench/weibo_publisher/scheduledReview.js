// 复用本次采集的内存截图，逐件验图。异常项只传内部商品编号，不回传图片。
import { collage } from "./collage.js";
import { checkInternalText, publicFacts, salePrice } from "./listingDraft.js";

export async function scheduledReview(state, flat, recheck = false) {
  const prior = new Set(recheck ? [] : state.captures.filter(row => row.payload.count || !row.payload.error).map(row => row.goods));
  const linked = new Set([...flat.jobs, ...flat.products].map(row => row.goods));
  const items = [];
  let skipped = recheck ? state.skipped : 0;
  const reasons = {source:[], price:[], text:[], images:[]};
  for (const row of flat.collected) {
    if (!recheck && (prior.has(row.goods) || !row.count)) continue;
    if (linked.has(row.goods)) {
      skipped++;
      continue;
    }
    if (row.error || row.syncIssue || row.restricted || row.shelfStatus !== "在售") {
      reasons.source.push(row.goods);
      continue;
    }
    if (!row.count || row.count + row.filtered !== row.total || row.count > 200) {
      reasons.images.push(row.goods);
      continue;
    }
    let stage = "price";
    try {
      const price = salePrice(row, flat.collectionPlan?.pricing ?? flat.markup ?? "10");
      if (!price) {
        reasons.price.push(row.goods);
        continue;
      }
      stage = "text";
      const facts = publicFacts(row).normalize("NFKC").replace(/[\u200b-\u200d\ufeff]/g, "").trim();
      checkInternalText(facts, row);
      publicFacts({facts});
      if (facts.split(/\D+/).includes(row.goods) || /商户|货号|编号|营地|YYW\d/i.test(facts)) {
        reasons.text.push(row.goods);
        continue;
      }
      stage = "images";
      const images = Array.from({length:row.count}, (_, i) => flat[`shot:${row.goods}:${i}`]);
      if (!images.every(src => /^data:image\/(jpeg|png|webp);base64,/.test(src))) {
        reasons.images.push(row.goods);
        continue;
      }
      if (images.length === 1) {
        const img = new Image();
        img.src = images[0];
        await img.decode();
      } else {
        await collage(images.map(src => ({src})));
      }
      items.push({goods:row.goods, facts, price, count:row.count});
    } catch {
      reasons[stage].push(row.goods);
    }
  }
  return {reasons, items, skipped};
}
