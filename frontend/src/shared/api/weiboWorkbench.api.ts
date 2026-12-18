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

const STATE = "/workbench/weibo/state";
const COMMANDS = "/workbench/weibo/commands";

export type WeiboAction =
  | "collect" | "syncPrice" | "downloadOriginals" | "collage" | "generateCopy"
  | "publish" | "preview" | "bookSchedule" | "cancelSchedule" | "lookup" | "resolve" | "editPost";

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
};

export const emptyState: WeiboState = {
  revision: "00000000-0000-0000-0000-000000000000",
  jobs: [], archives: [], captures: [], assets: [],
  settings: { interval: "60", daily: "10", topics: "", nextCode: "YYW001",
    markup: null, collectionPlan: null, collectionReport: "" },
};
