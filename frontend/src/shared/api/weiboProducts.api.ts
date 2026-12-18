import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export interface WeiboProduct {
  goods: string;
  capture?: {
    original?: string | null;
    cost?: string | null;
    display?: string | null;
    game?: string | null;
    camp?: string | null;
    listedAt?: string | null;
    shelfStatus?: string | null;
    syncIssue?: string | null;
    capturedAt?: number | null;
    priceUpdatedAt?: number | null;
    syncedAt: number;
  } | null;
  product?: {
    code?: string | null;
    peerCode?: string | null;
    camp?: string | null;
    floorPrice?: string | null;
    floorPriceAuto?: boolean | null;
    system?: string | null;
    peer?: string | null;
    crab?: string | null;
    privatePrice?: string | null;
    platform?: string | null;
    price?: string | null;
    updatedAt: number;
  } | null;
  priceAlert?: {
    id: string;
    at: number;
    changes: {
      label: "原价" | "折后提货价" | "展示价";
      before: string;
      after: string;
      delta: string;
    }[];
  } | null;
}

type ProductList = { items: WeiboProduct[] };
const path = "/workbench/weibo/products";

// 扩展传入的是运行时对象。双向只取共享字段，原始标题、文案、配图和本机任务不参与。
function sharedFields({ goods, capture, product }: WeiboProduct): WeiboProduct {
  return {
    goods,
    capture: capture && {
      original: capture.original, cost: capture.cost, display: capture.display, game: capture.game,
      camp: capture.camp, listedAt: capture.listedAt, shelfStatus: capture.shelfStatus,
      syncIssue: capture.syncIssue, capturedAt: capture.capturedAt, syncedAt: capture.syncedAt,
      priceUpdatedAt: capture.priceUpdatedAt,
    },
    product: product && {
      code: product.code, peerCode: product.peerCode, camp: product.camp, floorPrice: product.floorPrice,
      floorPriceAuto: product.floorPriceAuto, system: product.system, peer: product.peer, crab: product.crab,
      privatePrice: product.privatePrice, platform: product.platform, price: product.price, updatedAt: product.updatedAt,
    },
  };
}

function fromServer(item: WeiboProduct): WeiboProduct {
  return { ...sharedFields(item), priceAlert: item.priceAlert };
}

function productList(data: ProductList) {
  if (!Array.isArray(data?.items)) throw new Error("共享商品数据不完整，请刷新商品。");
  return { items: data.items.map(fromServer) };
}

export const weiboProductsApi = {
  async edit(item: WeiboProduct, fields: Record<string, string | null>, signal?: AbortSignal) {
    const body = { ...fields, expectedVersion: item.product?.updatedAt ?? null, expectedCost: item.capture?.cost ?? null };
    return fromServer((await api.patch<WeiboProduct>(path + "/" + item.goods, body, { signal })).data);
  },
  async list(signal?: AbortSignal): Promise<ProductList> {
    // 价格变动的已读状态属于当前账号，刷新时始终直读最新记录。
    const config: CacheAwareRequestConfig = { signal, bypassCache: true };
    return productList((await api.get<ProductList>(path, config)).data);
  },
  async sync(items: WeiboProduct[], signal?: AbortSignal): Promise<ProductList> {
    const body = { items: items.map(sharedFields) };
    return productList((await api.post<ProductList>(path + "/sync", body, { signal })).data);
  },
  async read(goods: string, alertId: string, signal?: AbortSignal): Promise<WeiboProduct> {
    if (!/^\d{1,18}$/.test(goods)) throw new Error("商品编号无效，请刷新商品。");
    const { data } = await api.post<WeiboProduct>(`${path}/${goods}/read`, { alertId }, { signal });
    if (data?.goods !== goods) throw new Error("未能确认已读结果，请刷新商品。");
    return fromServer(data);
  },
};
