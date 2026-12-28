// 只交接直达页面时外壳的首次服务端读取。面板接手即清空，不缓存页面数据或重试结果。
export function createEntryRead<T>(path: string) {
  let pending: { request: Promise<T>; current: () => boolean } | undefined;
  function clear() { pending = undefined; }
  function offer(request: Promise<T>, sameSession: () => boolean) {
    clear();
    if (window.location.hash.split("?")[0] !== "#" + path) return;
    const { href } = window.location;
    const expires = performance.now() + 5000;
    pending = {
      request,
      current: () => performance.now() < expires && window.location.href === href && sameSession(),
    };
    void request.catch(() => { if (pending?.request === request) clear(); });
  }
  function read(load: () => Promise<T>) {
    const entry = pending;
    clear();
    if (!entry?.current()) return load();
    // 外壳在切回前台时可能取消旧请求。面板仍可独立完成初始化。
    return entry.request.catch(() => load());
  }
  return { offer, read, clear };
}
