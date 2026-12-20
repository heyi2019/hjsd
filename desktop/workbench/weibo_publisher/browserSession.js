// 每次操作从 ERP 读取最新版本。队列状态变更在继续操作第三方页面前落库。
import { fromState, toState } from "./stateAdapter.mjs";
import { enqueue, setSharedCapture } from "./queue.js";
import "./commandBridge.js";
import { scheduledReview } from "./scheduledReview.js";
import { collage } from "./collage.js";
import { targets } from "./materials.js";
import { availableCode, checkInternalText, publicFacts, salePrice } from "./listingDraft.js";

setSharedCapture(goods => window.__stock(goods));

// 只在内存中复用单件入队逻辑。全部成功后，ERP 重新核对版本并一次追加。
async function prepareReviewed(state, flat, topics, commandId) {
  const urls = targets(topics);
  const pricing = flat.collectionPlan?.pricing ?? flat.markup ?? "10";
  const original = flat.jobs.length;
  const queued = new Set(flat.jobs.map(job => job.goods));
  const first = flat.next;
  for (const [index, item] of state.approved.entries()) {
    const { goods, code, price, text } = item.draft;
    if (queued.has(goods)) continue;
    const row = flat.collected.find(c => c.goods === goods);
    if (salePrice(row, pricing) !== price) throw new Error("售价与已保存定价不符，请先保存定价并重新审核。");
    const body = text.replace(code, "").replace("¥" + price, "");
    checkInternalText(body, row);
    publicFacts({facts:body});
    if (!item.images.every(src => /^data:image\/(jpeg|png|webp);base64,/.test(src)))
      throw new Error("请重新采集有效的游戏截图。");
    const image = item.images.length === 1 ? item.images[0] : await collage(item.images.map(src => ({src})));
    await enqueue({goods, code, price, copy:text, sync:false, requiresSharedCheck:true}, urls, [image]);
    window.__yyxReport(commandId, {message: `正在准备入队 ${index+1}/${state.approved.length}`});
  }
  const jobs = flat.jobs.slice(original);
  const pictures = Object.fromEntries(jobs.map(job => [job.batch, flat[job.batch]]));
  const delta = toState({jobs, ...pictures}, state.revision);
  return {jobs:delta.jobs, assets:delta.assets, next:availableCode(first, flat.jobs, flat.products)};
}

export async function run({ state, command }) {
  if (command.action === "publish" && command.payload.revision !== state.revision)
    return { ok: false, error: "发布队列已更新，请刷新并重新确认。" };
  const { flat, revision } = fromState(state);
  if (command.action === "recheck") {
    const review = await scheduledReview(state, flat, true);
    return {ok:true, review:{...review, revision}};
  }
  const areas = { local: flat, session: {} };
  let version = revision;
  let pending = Promise.resolve();
  window.__host = (method, args) => {
    if (!method.startsWith("storage.")) return window.__tabs(method, args);
    const area = areas[args.area];
    const keys = args.keys;
    if (method === "storage.get") {
      const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys ?? area);
      return Promise.resolve(structuredClone(Object.fromEntries(list.map(k =>
        [k, Object.hasOwn(area, k) ? area[k] : keys?.[k]]))));
    }
    if (method === "storage.set") Object.assign(area, structuredClone(args.items));
    if (method === "storage.remove") for (const k of [].concat(keys)) delete area[k];
    if (method === "storage.clear") for (const k of Object.keys(area)) delete area[k];
    if (args.area === "local" && command.action !== "enqueueReviewed") {
      pending = pending.then(async () => {
        version = await window.__save(toState(flat, version));
      });
    }
    return pending;
  };
  window.__yyxReport = (_, progress) => {
    pending = pending.then(() => window.__progress(progress));
  };
  try {
    if (command.action === "enqueueReviewed") {
      try {
        const result = await prepareReviewed(state, flat, command.payload.topics, command.id);
        await pending;
        return {ok:true, result};
      } catch (error) {
        return {ok:false, error:String(error.message || error).slice(0, 300)};
      }
    }
    const outcome = await window.__yyxCommand(command);
    await pending;
    if (outcome.ok && command.action === "collect" && command.payload._scheduledSlot &&
        flat.collectionPlan?.enabled === true && flat.collectionPlan.autoApprove === true) {
      outcome.review = await scheduledReview(state, flat);
      outcome.review.revision = version;
    }
    return outcome;
  } finally {
    delete window.__host;
    delete window.__yyxReport;
  }
}
