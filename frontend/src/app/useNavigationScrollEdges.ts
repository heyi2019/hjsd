import { useEffect, useRef } from "react";

/** 侧栏可见时根据滚动位置更新顶部和底部渐隐。 */
export function useNavigationScrollEdges(enabled: boolean) {
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    if (!enabled || !nav) return;
    const EDGE = 18;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const max = nav.scrollHeight - nav.clientHeight;
      nav.style.setProperty("--edge-top", `${Math.min(nav.scrollTop, EDGE)}px`);
      nav.style.setProperty("--edge-bottom", `${Math.min(Math.max(max - nav.scrollTop, 0), EDGE)}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    schedule();
    nav.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      nav.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      nav.style.removeProperty("--edge-top");
      nav.style.removeProperty("--edge-bottom");
    };
  }, [enabled]);
  return navRef;
}
