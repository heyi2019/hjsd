import { readExhausted } from "../reload/recoveryPolicy";

// 只交接直达页面时外壳的首次服务端读取。面板接手即清空，不缓存页面数据或重试结果。
export function createEntryRead<T>(path: string) {
  let pending: { request: Promise<T>; value?: T; current: () => boolean } | undefined;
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
    const offered = pending;
    void request.then(
      value => { if (pending === offered) offered.value = value; },
      error => { if (pending === offered && !readExhausted(error)) clear(); },
    );
  }
  // 渲染可被打断，首次绘制只查看已完成的结果，正式读取时再交接。
  function peek() {
    return pending?.current() ? pending.value : undefined;
  }
  function read(load: () => Promise<T>) {
    const entry = pending;
    clear();
    if (!entry?.current()) return load();
    // 外壳在切回前台时可能取消旧请求。面板仍可独立完成初始化。
    return entry.request.catch(error => {
      if (readExhausted(error)) throw error;
      return load();
    });
  }
  return { offer, read, peek, clear, hasCurrent: () => Boolean(pending?.current()) };
}

// 仅协调后台读取顺序。请求完成、失败或等待超时均放行，不改变原请求的结果。
export function boundedWait(request: Promise<unknown>, limit: number) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, limit);
    const finish = () => {
      window.clearTimeout(timer);
      resolve();
    };
    void request.then(finish, finish);
  });
}
