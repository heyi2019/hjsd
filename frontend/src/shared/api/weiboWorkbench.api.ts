import { api } from "./client";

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

const WEIBO = "/workbench/weibo";
const STATE = `${WEIBO}/state`;
const COMMANDS = `${WEIBO}/commands`;

export type WeiboAction =
  | "collect" | "syncPrice" | "downloadOriginals" | "collage" | "generateCopy"
  | "publish" | "preview" | "bookSchedule" | "cancelSchedule" | "lookup" | "resolve" | "editPost"
  | "openLogin" | "sendSms" | "loginMerchant" | "loginStatus" | "weiboQr";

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
  QUEUED: "等待执行器领取", RUNNING: "执行中", SUCCEEDED: "已完成",
  FAILED: "执行失败", CANCELLED: "已取消",
};

export const commandActionText: Record<string, string> = {
  collect: "采集号库", syncPrice: "同步价格", downloadOriginals: "下载原图",
  collage: "拼图", generateCopy: "生成文案", publish: "发布", preview: "预填",
  bookSchedule: "预约发布", cancelSchedule: "取消预约", lookup: "查帖",
  resolve: "核对处置", editPost: "编辑原帖", openLogin: "打开登录页",
  sendSms: "获取验证码", loginMerchant: "氪金联盟登录", loginStatus: "登录状态", weiboQr: "微博扫码登录",
};

function checkState(data: WeiboState): WeiboState {
  if (!data || typeof data.revision !== "string" || !Array.isArray(data.jobs) || !data.settings)
    throw new Error("工作台状态不完整，请刷新重试。");
  return data;
}

export const weiboWorkbenchApi = {
  async load(signal?: AbortSignal): Promise<WeiboState> {
    return checkState((await api.get<WeiboState>(STATE, { signal })).data);
  },
  async save(state: WeiboState, signal?: AbortSignal): Promise<WeiboState> {
    return checkState((await api.put<WeiboState>(STATE, state, { signal })).data);
  },
  async commands(signal?: AbortSignal): Promise<WeiboCommand[]> {
    const data = (await api.get<{ items: WeiboCommand[] }>(COMMANDS, { signal })).data;
    return Array.isArray(data?.items) ? data.items : [];
  },
  async submit(action: WeiboAction, payload: Record<string, unknown>, signal?: AbortSignal): Promise<WeiboCommand> {
    return (await api.post<WeiboCommand>(COMMANDS, { action, payload }, { signal })).data;
  },
  async cancel(id: number, signal?: AbortSignal): Promise<WeiboCommand> {
    return (await api.post<WeiboCommand>(`${COMMANDS}/${id}/cancel`, {}, { signal })).data;
  },
  async worker(signal?: AbortSignal): Promise<{ status: string; pid: number | null; runner: string }> {
    return (await api.get<{ status: string; pid: number | null; runner: string }>(`${COMMANDS}/worker`, { signal })).data;
  },
  // 远程登录画面：执行器截图投到 ERP，操作转发（登录态留在执行器）。
  async captchaOpen(platform: "merchant" | "weibo"): Promise<{ tabKey: string; width: number; height: number; url: string }> {
    return (await api.post(`${WEIBO}/captcha/open`, { platform })).data;
  },
  async captchaSnapshot(tabKey: string): Promise<{ image: string; width: number; height: number; url: string }> {
    return (await api.post(`${WEIBO}/captcha/snapshot`, { tabKey })).data;
  },
  async captchaAction(tabKey: string, action: Record<string, unknown>): Promise<void> {
    await api.post(`${WEIBO}/captcha/action`, { tabKey, action });
  },
};

export const emptyState: WeiboState = {
  revision: "00000000-0000-0000-0000-000000000000",
  jobs: [], archives: [], captures: [], assets: [],
  settings: { interval: "60", daily: "10", topics: "", nextCode: "YYW001",
    markup: null, collectionPlan: null, collectionReport: "" },
};
