import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useCallback, useRef } from "react";

// 首次用电脑进入列表时让导航、筛选和加载反馈先绘制。请求立即发出，
// 若响应本来就慢，收到数据时绘制已结束。后续筛选、分页和返回不再等待。
export function useListFirstPaint(options?: { narrowPreloaded: boolean }) {
  const mobile = useH5Viewport(options === undefined);
  // 订单和客户仅对窄窗预挂列表生效。记录挂载状态，激活后不重新判断是否预挂。
  const narrow = useRef(options?.narrowPreloaded);
  const started = useRef(false);
  return useCallback((signal: AbortSignal) => {
    if (started.current || document.hidden || signal.aborted) return;
    started.current = true;
    if (narrow.current !== undefined) {
      if (!narrow.current || !window.matchMedia("(max-width: 640px) and (pointer: fine) and (hover: hover)").matches) return;
    }
    // 窄窗沿用手机布局。触屏仍立即显示数据，鼠标端先绘制选中状态。
    if (mobile && !window.matchMedia("(pointer: fine) and (hover: hover)").matches) return;
    return new Promise<void>(resolve => {
      // 标签页转入后台时浏览器可能暂停动画帧。
      const timeout = window.setTimeout(finish, 80);
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
      function finish() {
        window.clearTimeout(timeout);
        cancelAnimationFrame(frame);
        signal.removeEventListener("abort", finish);
        document.removeEventListener("visibilitychange", finish);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
      document.addEventListener("visibilitychange", finish);
    });
  }, [mobile]);
}
