import { createContext, useContext, useEffect, useRef } from "react";
import { canWarmModules } from "../lib/networkWarmup";

type Preload = () => Promise<unknown>;

// 页面决定可预热的授权范围，独立取数的面板在首屏提交后才启动队列。
export const PanelPreloads = createContext<readonly Preload[]>([]);

export function usePanelPreload(ready: boolean) {
  useIdlePreload(ready, useContext(PanelPreloads));
}

/** 只加载传入的授权模块。串行执行，离开页面或标签页转入后台时暂停。 */
export function useIdlePreload(active: boolean, modules: readonly (Preload | undefined)[]) {
  const warmed = useRef(new Set<Preload>());
  const pending = useRef<Promise<void>>();
  useEffect(() => {
    if (!active) return;
    const queue = [...new Set(modules)].filter((item): item is Preload => !!item && !warmed.current.has(item));
    if (!queue.length) return;
    let cancelled = false;
    let timer: number | undefined;
    let idle: number | undefined;

    function run() {
      timer = idle = undefined;
      if (cancelled || document.hidden || !canWarmModules()) return;
      const load = queue.shift();
      if (!load) return;
      warmed.current.add(load);
      pending.current = Promise.resolve().then(load).then(() => {}, () => {
        warmed.current.delete(load);
      }).finally(() => {
        pending.current = undefined;
        schedule();
      });
    }
    function schedule() {
      if (cancelled || pending.current || document.hidden || !queue.length || timer !== undefined || idle !== undefined || !canWarmModules()) return;
      if (window.requestIdleCallback) idle = window.requestIdleCallback(run, { timeout: 1200 });
      else timer = window.setTimeout(run, 100);
    }
    document.addEventListener("visibilitychange", schedule);
    if (pending.current) void pending.current.then(schedule);
    else schedule();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", schedule);
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, [active, modules]);
}
