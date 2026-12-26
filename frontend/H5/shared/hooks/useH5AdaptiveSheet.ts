import { useLayoutEffect, type RefObject } from "react";

export function useH5AdaptiveSheet(root: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    if (!active || typeof ResizeObserver === "undefined") return;
    let wrap: HTMLElement | null = null;
    let observer: ResizeObserver | undefined;
    function attach() {
      const target = root.current?.closest<HTMLElement>(".ant-modal-wrap.h5-sheet-adaptive");
      const panel = target?.querySelector<HTMLElement>(".ant-modal-content");
      if (!target || !panel) return false;
      wrap = target;
      const position = () => {
        const available = target.clientHeight;
        if (!available) return;
        // 始终按悬浮宽度试排，避免换行导致两种布局反复切换。
        target.toggleAttribute("data-centered", true);
        const height = panel.offsetHeight;
        target.toggleAttribute("data-centered", height > 0 && height * 3 < available);
      };
      observer = new ResizeObserver(position);
      observer.observe(target);
      observer.observe(panel);
      position();
      return true;
    }
    // 首次打开时 Portal 可能在下一次提交才挂载。
    const frame = attach() ? 0 : requestAnimationFrame(attach);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      wrap?.removeAttribute("data-centered");
    };
  }, [root, active]);
}
