import { useCallback, useSyncExternalStore } from "react";

const busy = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notify() {
  for (const listener of listeners) listener();
}

/** 同一操作和目标防重，卸载后仍跟踪请求；不同目标或操作互不阻塞。 */
export function useKeyedAsyncAction(namespace: string, key: string) {
  const identity = JSON.stringify([namespace, key]);
  const getSnapshot = useCallback(() => busy.has(identity), [identity]);
  const pending = useSyncExternalStore(subscribe, getSnapshot, () => false);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busy.has(identity)) return undefined;
    busy.add(identity);
    notify();
    try {
      return await action();
    } finally {
      busy.delete(identity);
      notify();
    }
  }, [identity]);
  return { pending, run };
}
