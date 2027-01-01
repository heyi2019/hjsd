import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

// 工作台本机状态：整份快照一次拉取、一次提交，按账号隔离。
export interface WeiboJob {
  id: string;
  goods: string;
  code: string;
  status: "ready" | "paused" | "unknown" | "sent" | "preview" | "duplicate";
  batch: string;
  price: string | null;
  payload: Record<string, unknown>;
}

export interface WeiboArchive {
  goods: string;
  code: string;
  revision: string;
  count: number;
  payload: Record<string, unknown>;
}

export interface WeiboCapture {
  goods: string;
  syncedAt: number;
  payload: Record<string, unknown>;
}

export interface WeiboAsset {
  deferred?: boolean;
  storageKey: string;
  images: string[];
}

export interface WeiboSettings {
  interval: string;
  daily: string;
  topics: string;
  nextCode: string;
  markup: Record<string, unknown> | null;
  collectionPlan: Record<string, unknown> | null;
  collectionReport: string;
}

export interface WeiboState {
  revision: string;
  jobs: WeiboJob[];
  archives: WeiboArchive[];
  captures: WeiboCapture[];
  assets: WeiboAsset[];
  settings: WeiboSettings;
}

const STATE = "/workbench/weibo/state";
const COMMANDS = "/workbench/weibo/commands";

export type WeiboAction =
  | "collect" | "recheck" | "syncPrice" | "syncInventory" | "collage" | "generateCopy"
  | "publish" | "lookup" | "resolve" | "verifyPublication"
  | "enqueue" | "enqueueReviewed" | "findPost";

export interface WeiboCommand {
  id: number;
  action: string;
  status: string;
  payload: Record<string, unknown>;
  progress: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  error: string;
  attempt: number;
}

export const commandStatusText: Record<string, string> = {
  QUEUED: "排队中", RUNNING: "执行中", SUCCEEDED: "已完成",
  FAILED: "执行失败", CANCELLED: "已取消",
};

export const commandActionText: Record<string, string> = {
  collect: "采集号库", syncPrice: "同步价格", syncInventory: "同步助手库存", downloadOriginals: "下载原图",
  collage: "拼图", generateCopy: "生成文案", publish: "发布", preview: "预填",
  bookSchedule: "预约发布", cancelSchedule: "取消预约", lookup: "查帖",
  resolve: "核对处置", editPost: "编辑原帖", openLogin: "打开登录页",
  sendSms: "获取验证码", loginMerchant: "氪金联盟登录", loginStatus: "登录状态", weiboQr: "微博扫码登录",
  recheck: "异常复检", enqueue: "加入队列", enqueueReviewed: "审核通过入队", verifyPublication: "核对原帖", findPost: "搜索原帖",
};

function checkState(data: WeiboState): WeiboState {
  if (!data || typeof data.revision !== "string" || !Array.isArray(data.jobs) || !data.settings)
    throw new Error("工作台状态不完整，请刷新重试。");
  return data;
}

export type LoginPlatform = "merchant" | "weibo";
export type LoginInput = {
  moves?: { kind: "move"; x: number; y: number }[];
  pointer?: { kind: "down" | "move" | "up" | "cancel"; x: number; y: number };
  key?: string;
};
export type LoginWindow = { platform: LoginPlatform; window: string };
export type LoginView = {
  loggedIn?: boolean; image?: string; waiting?: boolean; closed?: boolean; error?: string;
};

export type ChromeProduct = {
  goods: string; cost: string; game: string; title: string;
  camp?: string; listedAt?: string; original?: string; display?: string;
  images: string[]; filtered: number;
};

export type WeiboReview = {
  goods: string;
  version: string | null;
  code: string;
  price: string;
  text: string;
  selected: number[];
  decision: "待审核" | "已通过" | "需修改";
  current: boolean;
};

export const weiboWorkbenchApi = {
  async assistantStatus(signal: AbortSignal): Promise<boolean | null> {
    const { data } = await api.get<{ connected: boolean | null }>(COMMANDS + "/assistant-status",
      { signal, timeout: 5000, bypassCache: true } as CacheAwareRequestConfig);
    return typeof data?.connected === "boolean" ? data.connected : null;
  },
  async reviews() {
    return (await api.get<{revision: string; items: WeiboReview[]}>(STATE + "/reviews",
      {bypassCache: true} as CacheAwareRequestConfig)).data;
  },
  async saveReviews(revision: string, items: WeiboReview[]) {
    return (await api.put<{version: string}>(STATE + "/reviews", {revision, items})).data;
  },
  async importChromePage(revision: string, items: ChromeProduct[], signal: AbortSignal, retry?: { task: number; label: string }) {
    return (await api.post<{ count: number; revision: string }>(STATE + "/chrome-page", { revision, items, retry }, { signal, timeout: 45000 })).data;
  },
  async openWebsite(platform: LoginPlatform, signal?: AbortSignal) {
    await api.post(COMMANDS + "/open-website", { platform }, { signal });
  },
  async loginView(target: LoginWindow, mode: "open" | "check" | "close" | "status", input?: LoginInput, signal?: AbortSignal) {
    return (await api.post<LoginView>(COMMANDS + "/login-view", { ...target, mode, ...input },
      { signal, timeout: 28000 })).data;
  },
  async load(signal?: AbortSignal): Promise<WeiboState> {
    return checkState((await api.get<WeiboState>(STATE + "/summary", { signal })).data);
  },
  async assets(revision: string, goods: string[]): Promise<WeiboAsset[]> {
    return (await api.post<WeiboAsset[]>(STATE + "/assets", { revision, goods })).data;
  },
  async saveSettings(payload: Pick<WeiboState, "revision" | "settings">): Promise<{ revision: string }> {
    return (await api.put<{ revision: string }>(STATE + "/settings", payload)).data;
  },
  async commands(signal?: AbortSignal, target?: number | "summary"): Promise<WeiboCommand[]> {
    const params = target === "summary" ? { summary: true } : { command_id: target };
    const data = (await api.get<{ items: WeiboCommand[] }>(COMMANDS, { signal, params })).data;
    return Array.isArray(data?.items) ? data.items : [];
  },
  async submit(action: WeiboAction, payload: Record<string, unknown>, signal?: AbortSignal): Promise<WeiboCommand> {
    return (await api.post<WeiboCommand>(COMMANDS, { action, payload }, { signal })).data;
  },
  async cancel(id: number, signal?: AbortSignal): Promise<WeiboCommand> {
    return (await api.post<WeiboCommand>(`${COMMANDS}/${id}/cancel`, {}, { signal })).data;
  },
};
