import { clearApiCache } from "../api/client";

export type ReferenceData = "employees" | "teams" | "pools" | "gameTypes" | "optionSets" | "formFields" | "formSections";
type ChangeOrigin = "local" | "remote" | "refresh";

const listeners = new Map<ReferenceData, Set<(origin: ChangeOrigin) => void>>();
const eventKey = "hj.reference-data-changed";
const resources = new Set<ReferenceData>(["employees", "teams", "pools", "gameTypes", "optionSets", "formFields", "formSections"]);

function dispatchReferenceDataChanged(resource: ReferenceData, origin: ChangeOrigin): void {
  for (const listener of listeners.get(resource) ?? []) listener(origin);
}

export function subscribeReferenceDataChanged(resource: ReferenceData, listener: (origin: ChangeOrigin) => void): () => void {
  let subscribers = listeners.get(resource);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(resource, subscribers);
  }
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export function notifyReferenceDataChanged(resource: ReferenceData): void {
  dispatchReferenceDataChanged(resource, "local");
  try {
    localStorage.setItem(eventKey, JSON.stringify({ resource, id: `${Date.now()}-${Math.random()}` }));
  } catch {
    // 本页联动已完成；存储不可用时不影响已成功的写入。
  }
}

/** 读取到最新资料后更新当前页面；读取本身不向其它标签页广播。 */
export function notifyReferenceDataRefreshed(resource: ReferenceData): void {
  dispatchReferenceDataChanged(resource, "refresh");
}

function onStorage(event: StorageEvent): void {
  if (event.key !== eventKey || !event.newValue) return;
  try {
    const { resource } = JSON.parse(event.newValue) as { resource?: ReferenceData };
    if (!resource || !resources.has(resource)) return;
    clearApiCache();
    dispatchReferenceDataChanged(resource, "remote");
  } catch {
    // 忽略其它页面写入的无效消息。
  }
}

window.addEventListener("storage", onStorage);
if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener("storage", onStorage));

/** 仅补读断网或超时的资料，恢复通知消费一次，切换来源或手动刷新时取消。 */
export function retryReferenceOnReconnect(error: unknown, retry: () => void) {
  const code = (error as { code?: string } | null)?.code;
  if (!code || !["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT"].includes(code)) return;
  window.addEventListener("erp:connection-restored", retry, { once: true });
  return () => window.removeEventListener("erp:connection-restored", retry);
}
