import type { WeiboCapture, WeiboState } from "@/shared/api/weiboWorkbench.api";
import { artworkRead, artworkWrite, type Detail } from "@/shared/api/artwork.api";
import { availableCode, checkInternalText, priceRule, publicFacts, quotedPrice } from "../../../../../desktop/workbench/weibo_publisher/listingDraft.js";
import { collectionDefaults, collectionPlan, type CollectionForm } from "../collection/collectionPlan";

export function previewPricing({mode, fixed, markup, tiers}: CollectionForm) {
  try {
    const calculate = priceRule(collectionPlan({...collectionDefaults, mode, fixed, markup, tiers}).pricing);
    return { quote: (item: WeiboCapture) => quotedPrice(item.payload, calculate), error: "" };
  } catch (e) {
    return { quote: () => "", error: e instanceof Error ? e.message : "请核对定价规则。" };
  }
}

export function previewCode(state: WeiboState, goods: string) {
  const existing = [...state.jobs, ...state.archives].find(row => row.goods === goods)?.code;
  const next = state.settings.nextCode;
  return existing || availableCode(/^YYW\d{1,12}$/.test(next) ? next : "YYW001", state.jobs, state.archives);
}

function checkPrivacy(text: string, item: WeiboCapture) {
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200d\ufeff]/g, "");
  checkInternalText(normalized, item.payload);
  if (normalized.split(/\D+/).includes(item.goods) || /商户|货号|编号|营地|YYW\d/i.test(normalized))
    throw new Error("请移除商户编号、营地 ID 等内部资料。");
  return normalized;
}

export function previewFacts(item: WeiboCapture) {
  try {
    return checkPrivacy(publicFacts(item.payload), item);
  } catch {
    return "";
  }
}

export function listingCopy(item: WeiboCapture, code: string, price: string, facts: string) {
  if (!/^YYW\d{1,12}$/.test(code) || !/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/.test(price) || !/[1-9]/.test(price))
    throw new Error("请核对我方编号和发布售价。");
  const body = publicFacts({facts: checkPrivacy(facts.trim(), item)});
  return `🔥 ¥${price} ｜ ${code}\n${body}\n\n详情请私信`;
}

export function checkEditedCopy(item: WeiboCapture, code: string, price: string, copy: string) {
  if (copy.match(/YYW\d+/gi)?.join() !== code || copy.match(/[¥￥]\s*\d+(?:\.\d+)?/g)?.join() !== "¥" + price) throw new Error("编号或售价有变，请重新生成文案。");
  publicFacts({facts: checkPrivacy(copy.replace(code, "").replace("¥" + price, ""), item)});
}

export async function assistedCopy(item: WeiboCapture, code: string, price: string, facts: string,
  key: string, active: () => boolean) {
  listingCopy(item, code, price, facts);
  // 描述模块默认对分组标题走规则排版。以普通文本提交，价格和编号只在本机补入。
  const text = checkPrivacy(facts.trim(), item).replace(/【([^】]+)】/g, "\n$1：").trim();
  if (text.length > 2000) throw new Error("请将公开资料精简到 2000 字以内。");
  const id = await artworkWrite("descriptions/text", {text, use_model: true}, key);
  for (let i = 0; i < 60 && active(); i++) {
    const job = await artworkRead<Detail>("/jobs/" + id);
    if (!active()) return;
    if (job.status === "SUCCEEDED" && job.result.description)
      return listingCopy(item, code, price, job.result.description);
    if (!["PENDING", "QUEUED", "RUNNING", "WAITING", "PROCESSING"].includes(job.status))
      throw new Error(job.error || "未生成可用文案，请在 AI 作图中核对任务。");
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  if (active()) throw new Error("描述任务仍在处理，请稍后重试查看结果。");
}
