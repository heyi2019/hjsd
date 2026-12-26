import { useEffect } from "react";
import { captureApiSession } from "@/shared/api/client";

type Shortcut = { preload: () => Promise<void> };

/** 同一表单的多个入口共享模块。用户实际点击时直接加载，不等待预取队列。 */
export function useShortcutWarmup(visible: string, owner: string, shortcuts: Record<string, Shortcut>) {
  useEffect(() => {
    if (!visible) return;
    const network = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (network?.saveData || network?.effectiveType?.includes("2g")) return;

    const ids = new Set(visible.split(","));
    const current = captureApiSession();
    const queue = [...new Set(Object.entries(shortcuts).filter(([id]) => ids.has(id)).map(([, page]) => page))];
    if (!queue.length) return;
    let stopped = false;
    let idle: number | undefined;
    let timer: number | undefined;
    const valid = () => !stopped && current();

    function schedule() {
      if (!valid() || !queue.length) return;
      if (window.requestIdleCallback) idle = window.requestIdleCallback(run, { timeout: 1200 });
      else timer = window.setTimeout(run, 80);
    }

    function run() {
      if (!valid()) return;
      const page = queue.shift();
      if (page) void page.preload().then(schedule, schedule);
    }

    // 资料与首个高频表单并行，后续工具逐个利用空闲时间加载。
    function start() {
      if (!valid()) return;
      run();
      if (["HS", "TH", "DG", "studio", "deposit"].some(id => ids.has(id))) {
        void import("./shortcutReferences").then(({ prepareShortcutReferences }) => {
          if (valid()) return prepareShortcutReferences(ids, valid);
        }).catch(() => undefined);
      }
    }
    if (window.requestIdleCallback) idle = window.requestIdleCallback(start, { timeout: 1200 });
    else timer = window.setTimeout(start, 350);
    return () => {
      stopped = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
    };
  }, [visible, owner, shortcuts]);
}
