// 扩展扁平 chrome.storage 快照 ↔ ERP state API 结构化快照 的双向适配器。
// 约定：已知关键字段提到独立列（可索引/可校验），其余字段原样进 payload JSONB，演进零损。

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = v => (v == null ? "" : String(v));
const amount = v => {
  if (v == null || v === "") return null;
  const s = String(v);
  return /^\d{1,16}(\.\d{1,2})?$/.test(s) && /[1-9]/.test(s) ? s : null;
};

// 扁平 storage → 结构化 state API 请求体。
export function toState(flat, revision) {
  const jobs = (Array.isArray(flat.jobs) ? flat.jobs : []).map(job => {
    const { id, goods, code, status, batch, price, ...payload } = job || {};
    return {
      id: str(id), goods: str(goods), code: str(code), status: str(status) || "ready",
      batch: str(batch), price: amount(price), payload,
    };
  }).filter(j => UUID.test(j.id) && j.goods && j.code && j.batch);

  const archives = (Array.isArray(flat.products) ? flat.products : []).map(p => {
    const { goods, code, revision, count, ...payload } = p || {};
    return {
      goods: str(goods), code: str(code), revision: str(revision),
      count: Number.isFinite(count) ? count : 0, payload,
    };
  }).filter(a => a.goods && a.code && UUID.test(a.revision));

  const captures = (Array.isArray(flat.collected) ? flat.collected : []).map(c => {
    const { goods, syncedAt, ...payload } = c || {};
    return { goods: str(goods), syncedAt: Number(syncedAt) || 0, payload };
  }).filter(c => c.goods);

  const assets = [];
  for (const [key, value] of Object.entries(flat)) {
    if (!Array.isArray(value) || value.some(v => typeof v !== "string")) continue;
    const isBatch = UUID.test(key);
    const isProductImages = key.startsWith("productImages:");
    if (!isBatch && !isProductImages) continue;
    assets.push({ storageKey: key, images: value });
  }

  for (const { goods, payload } of captures) {
    const images = Array.from({ length: payload.count || 0 }, (_, i) => flat[`shot:${goods}:${i}`]).filter(Boolean);
    if (images.length) assets.push({ storageKey: "shots:" + goods, images });
  }
  const settings = {
    interval: str(flat.interval || "60"), daily: str(flat.daily || "10"),
    topics: str(flat.topics || ""), nextCode: str(flat.next || "YYW001"),
    markup: flat.markup ?? null, collectionPlan: flat.collectionPlan ?? null,
    collectionReport: str(flat.collectionReport || ""),
  };

  // 未结构化承载的键（descriptionLibrary 等）不回存 ERP：
  // 它们是从 ERP artwork 域单向同步下来的样本或会话锁，由本地镜像保留。
  return { revision, jobs, archives, captures, assets, settings };
}

// 结构化 state API 响应 → 扁平 chrome.storage 快照。
export function fromState(state) {
  const flat = {};
  flat.jobs = (state.jobs || []).map(j => ({ ...(j.payload || {}),
    id: j.id, goods: j.goods, code: j.code, status: j.status, batch: j.batch,
    price: j.price ?? null,
  }));
  flat.products = (state.archives || []).map(a => ({ ...(a.payload || {}),
    goods: a.goods, code: a.code, revision: a.revision, count: a.count,
  }));
  flat.collected = (state.captures || []).map(c => ({ ...(c.payload || {}),
    goods: c.goods, syncedAt: c.syncedAt,
  }));
  for (const { storageKey, images } of state.assets || []) {
    if (storageKey.startsWith("shots:")) images.forEach((src, i) => { flat[`shot:${storageKey.slice(6)}:${i}`] = src; });
    else flat[storageKey] = images;
  }

  const s = state.settings || {};
  flat.interval = s.interval ?? "60";
  flat.daily = s.daily ?? "10";
  flat.topics = s.topics ?? "";
  flat.next = s.nextCode ?? "YYW001";
  if (s.markup != null) flat.markup = s.markup;
  if (s.collectionPlan != null) flat.collectionPlan = s.collectionPlan;
  if (s.collectionReport) flat.collectionReport = s.collectionReport;

  return { flat, revision: state.revision };
}

// ERP 快照覆盖本地镜像的对应键，同时保留本地独有键（descriptionLibrary 等）。
export function mergeIntoLocal(local, erpFlat) {
  return { ...local, ...erpFlat };
}
