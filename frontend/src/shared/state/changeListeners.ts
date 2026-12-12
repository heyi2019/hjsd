/** 每个数据源持有独立的订阅集合，退订只影响当前数据源。 */
export function createChangeListeners() {
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function notify() {
    for (const listener of listeners) listener();
  }
  return { subscribe, notify };
}
