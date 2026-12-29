import { useLayoutEffect, useRef } from "react";

// 台账由路由保活。只记录页面滚动，不让详情弹窗或表格内部滚动覆盖返回位置。
export function useLedgerScroll(active: boolean, key: string) {
  const saved = useRef<{ key: string; target: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const previous = saved.current;
    let frame: number | undefined;
    if (previous?.key === key) {
      const { target, top } = previous;
      const restore = () => {
        if (target.scrollTo) target.scrollTo({ top, behavior: "instant" });
        else target.scrollTop = top;
      };
      // 外层页签可能还处于隐藏状态，此时浏览器把滚动位置限制为零。
      restore();
      if (target.scrollTop !== top) frame = requestAnimationFrame(restore);
    } else {
      saved.current = null;
    }
    const remember = (event: Event) => {
      const target = event.target === document.body ? document.body : document.scrollingElement;
      if (target) saved.current = { key, target, top: target.scrollTop };
    };
    document.addEventListener("scroll", remember);
    document.body.addEventListener("scroll", remember);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.removeEventListener("scroll", remember);
      document.body.removeEventListener("scroll", remember);
    };
  }, [active, key]);
}
