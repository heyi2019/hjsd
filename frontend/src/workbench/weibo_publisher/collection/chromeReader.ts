import { weiboWorkbenchApi, type ChromeProduct, type WeiboState } from "@/shared/api/weiboWorkbench.api";

export const localChrome = () => import.meta.env.DEV && ["http://127.0.0.1:5188", "http://localhost:5188"].includes(location.origin);

export type Merchant = "panel" | "login" | "unknown";
type Page = {
  connected?: boolean; merchant?: Merchant; error?: string; batch?: string; next?: boolean; skipped?: number;
  items?: Omit<ChromeProduct, "images" | "filtered">[]; images?: string[]; filtered?: number;
};
type Runtime = { sendMessage: (id: string, request: string | Record<string, unknown>) => Promise<Page> };
export const extension = "chiebahpiemnnngnnkcflgpiholhnepf";

export function chromeRuntime() {
  return (window as Window & { chrome?: { runtime?: Runtime } }).chrome?.runtime;
}

export async function readChrome(message: Record<string, unknown>) {
  const result = await chromeRuntime()?.sendMessage(extension, message).catch(() => null);
  if (!result) throw new Error("请在当前 Chrome 启用或重新加载号库只读采集扩展（0.2.2 或更高版本），再刷新 ERP。");
  if (result.error === "login") throw new Error("请在当前 Chrome 登录氪金联盟并确认号库权限。");
  if (result.error === "busy") throw new Error("该浏览器正在采集，请稍后重试。");
  if (result.error && result.error !== "photo") throw new Error("未能读取完整号库资料，请检查登录和网络后重试。");
  return result;
}

// 只按原任务编号查找，避免新价格落在原筛选区间外时漏掉商品。
export async function recollectGroup(
  state: WeiboState, group: { task: number; label: string; goods: string[] }, pages: number,
  signal: AbortSignal, progress: (text: string) => void,
) {
  if (!Number.isInteger(pages) || pages < 1 || pages > 10) throw new Error("采集页数应为 1 至 10 页。");
  const reviews = await weiboWorkbenchApi.reviews();
  signal.throwIfAborted();
  if (reviews.revision !== state.revision) throw new Error("采集数据已更新，请刷新后再试。");
  const protectedGoods = new Set([...reviews.items, ...state.jobs, ...state.archives].map(row => row.goods));
  const current = new Set(state.captures.map(row => row.goods));
  const pending = new Set(group.goods.filter(id => current.has(id) && !protectedGoods.has(id)));
  if (!pending.size) throw new Error("当前商品已审核、入队或归档，无需重采。");
  const skipped = current.size ? group.goods.filter(id => current.has(id) && protectedGoods.has(id)).length : 0;
  const refreshed: string[] = [];
  let revision = state.revision;
  let failed = 0;
  const at = Date.now();
  const source = { task: group.task, label: group.label };
  for (let page = 1; page <= pages && pending.size; page++) {
    progress(`正在查找第 ${page} 页，已更新 ${refreshed.length} 件。`);
    const list = await readChrome({ action: "wangzhe-page", page, filters: {}, at, goods: [...pending] });
    signal.throwIfAborted();
    if (!list.batch || !list.items) throw new Error("未收到号库商品清单。");
    for (const { goods, cost, game, title, camp, original, display, listedAt } of list.items) {
      // 旧版扩展返回整页时也绝不读取其他商品截图。
      if (!pending.delete(goods)) continue;
      const photos = await readChrome({ action: "wangzhe-photos", batch: list.batch, goods });
      signal.throwIfAborted();
      if (photos.error || !photos.images?.length) { failed++; continue; }
      const saved = await weiboWorkbenchApi.importChromePage(revision, [{
        goods, cost, game, title, camp, original, display, listedAt, images: photos.images, filtered: photos.filtered ?? 0,
      }], signal, source);
      signal.throwIfAborted();
      revision = saved.revision;
      refreshed.push(goods);
    }
    if (!list.next) break;
  }
  const summary = `已更新 ${refreshed.length} 件，未找到或资料不全 ${pending.size} 件，截图失败 ${failed} 件。` + (skipped ? `已审核、入队或归档，跳过 ${skipped} 件。` : "");
  progress(summary);
  return { revision, refreshed };
}
