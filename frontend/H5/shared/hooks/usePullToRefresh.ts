import { useEffect, useRef, useState } from "react";

const DIRECTION_SLOP = 6;
const PULL_RESISTANCE = 0.5;

type PullToRefreshOptions = {
  /** 下拉超过阈值后触发。返回 Promise 时，刷新中状态会持续到 Promise 结束。 */
  onRefresh: () => void | Promise<unknown>;
  /** 触发刷新的下拉距离（px）。默认 64。 */
  threshold?: number;
  /** 为 true 时禁用下拉（如已有加载中）。 */
  disabled?: boolean;
};

/**
 * 移动端下拉刷新：页面滚动到顶后继续下拉触发 onRefresh。
 *
 * 实现要点：
 *  - 手势内部状态全部放 ref，仅 pullDistance / refreshing 进 state 供渲染，
 *    避免 touchmove 高频 setState 导致监听器反复重建。
 *  - touchmove 用 requestAnimationFrame 节流提交，抑制移动端高频事件。
 *  - 下拉距离做 0.5 阻尼并封顶 96px，避免过度拉伸。
 *  - 只在页面已回顶（scrollY<=0）时接管手势，列表内滚动不误触发。
 */
export function usePullToRefresh({ onRefresh, threshold = 64, disabled = false }: PullToRefreshOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const gesture = useRef({ startX: 0, startY: null as number | null, pulling: false, distance: 0, refreshing: false });
  const raf = useRef(0);

  useEffect(() => {
    if (disabled) {
      gesture.current.startY = null;
      gesture.current.pulling = false;
      gesture.current.distance = 0;
      setPullDistance(0);
      return;
    }

    const atTop = () => Math.max(window.scrollY, document.scrollingElement?.scrollTop ?? 0, document.body.scrollTop) <= 0;
    const commit = () => {
      raf.current = 0;
      setPullDistance(gesture.current.distance);
    };
    const schedule = () => {
      if (!raf.current) raf.current = requestAnimationFrame(commit);
    };

    const cancel = () => {
      if (gesture.current.refreshing) return;
      gesture.current.startY = null;
      gesture.current.pulling = false;
      gesture.current.distance = 0;
      setPullDistance(0);
    };
    const onStart = (event: TouchEvent) => {
      if (gesture.current.refreshing) return;
      if (event.touches.length !== 1 || !atTop()) return cancel();
      // 只响应当前列表，弹窗和后台保留的其他列表不参与手势。
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) return cancel();
      gesture.current.startX = event.touches[0].clientX;
      gesture.current.startY = event.touches[0].clientY;
      gesture.current.pulling = false;
      gesture.current.distance = 0;
    };
    const onMove = (event: TouchEvent) => {
      if (gesture.current.startY === null || gesture.current.refreshing) return;
      if (event.touches.length !== 1) return cancel();
      const dy = event.touches[0].clientY - gesture.current.startY;
      const dx = Math.abs(event.touches[0].clientX - gesture.current.startX);
      // 忽略起手抖动。横向滑动交给浏览器，直到松手都不再接管。
      if (!gesture.current.pulling && Math.max(dx, Math.abs(dy)) < DIRECTION_SLOP) return;
      if (dx >= Math.abs(dy) && dx >= DIRECTION_SLOP) return cancel();
      if (dy <= 0 || !atTop()) {
        if (gesture.current.distance !== 0) { gesture.current.distance = 0; schedule(); }
        return;
      }
      gesture.current.pulling = true;
      gesture.current.distance = Math.min(dy * PULL_RESISTANCE, 96);
      schedule();
      if (event.cancelable) event.preventDefault();
    };
    const onEnd = (event: TouchEvent) => {
      if (gesture.current.startY === null) return;
      // 最后一次移动与松手之间仍可能发生转向或回拉。
      const end = event.changedTouches[0];
      if (!end || !atTop()) return cancel();
      const dy = end.clientY - gesture.current.startY;
      const dx = Math.abs(end.clientX - gesture.current.startX);
      const shouldRefresh = gesture.current.pulling && gesture.current.distance >= threshold
        && dy > dx && dy * PULL_RESISTANCE >= threshold;
      gesture.current.startY = null;
      gesture.current.pulling = false;
      if (shouldRefresh) {
        gesture.current.refreshing = true;
        gesture.current.distance = 48;
        setRefreshing(true);
        schedule();
        const finish = () => {
          gesture.current.refreshing = false;
          gesture.current.distance = 0;
          setRefreshing(false);
          schedule();
        };
        Promise.resolve().then(() => onRefreshRef.current()).then(finish, finish);
      } else {
        gesture.current.distance = 0;
        schedule();
      }
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", cancel);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", cancel);
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [disabled, threshold]);

  return { containerRef, pullDistance, refreshing };
}
