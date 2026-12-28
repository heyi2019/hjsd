import { clearApiCache } from "../api/client";

export type ReferenceData = "employees" | "teams" | "pools" | "gameTypes" | "optionSets" | "formFields" | "formSections";
type ChangeOrigin = "local" | "remote" | "refresh";

type SharedRead = <T>(load: () => Promise<T>) => Promise<T>;
type Listener = (origin: ChangeOrigin, read: SharedRead) => void;
const listeners = new Map<ReferenceData, Set<Listener>>();
const eventKey = "hj.reference-data-changed";
const resources = new Set<ReferenceData>(["employees", "teams", "pools", "gameTypes", "optionSets", "formFields", "formSections"]);

function dispatchReferenceDataChanged(resource: ReferenceData, origin: ChangeOrigin): void {
  // 只合并同一次变更的同源请求。下一次变更即使紧随其后也会发起新读取。
  const reads = new Map<() => Promise<unknown>, Promise<unknown>>();
  const read: SharedRead = <T>(load: () => Promise<T>) => {
    const pending = reads.get(load);
    if (pending) return pending as Promise<T>;
    const task = load();
    reads.set(load, task);
    return task;
  };
  try {
    for (const listener of listeners.get(resource) ?? []) listener(origin, read);
  } finally {
    // 断线恢复可能稍后重用读取函数，不能复用失败的请求。
    reads.clear();
  }
}

export function subscribeReferenceDataChanged(resource: ReferenceData, listener: Listener): () => void {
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
