import { LoadingOutlined } from "@ant-design/icons";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { usePullToRefresh } from "@h5/shared/hooks/usePullToRefresh";
import "./H5PullToRefresh.css";

type RefreshAction = () => void | Promise<unknown>;
const noop = () => undefined;

export function H5RetryButton({ onReload }: { onReload?: RefreshAction }) {
  if (!onReload) return null;
  return <button type="button" className="h5-list-retry" onClick={() => onReload()}>重新加载</button>;
}

/** 指示器完全展开的高度，与 usePullToRefresh 封顶值对齐。 */
const INDICATOR_HEIGHT = 48;
const RELEASE_THRESHOLD = 48;

/**
 * 移动端下拉刷新包装容器：把列表包进来即可获得「下拉刷新 + 顶部指示器」。
 * 数据重载由调用方通过 onRefresh 提供（通常指向 list.load / reloadCurrent）。
 */
export function H5PullToRefresh({ onRefresh, disabled, children }: {
  onRefresh?: RefreshAction;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { containerRef, pullDistance, refreshing } = usePullToRefresh({
    onRefresh: onRefresh ?? noop, disabled: disabled || !onRefresh, threshold: RELEASE_THRESHOLD,
  });
  const height = refreshing ? INDICATOR_HEIGHT : pullDistance;
  const indicatorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    indicatorRef.current?.style.setProperty("--h5-pull-distance", `${height}px`);
  }, [height]);
  const ready = !refreshing && pullDistance >= RELEASE_THRESHOLD;

  return (
    <div ref={containerRef} className="h5-ptr">
      <div className="h5-ptr__indicator" ref={indicatorRef} aria-hidden>
        <span className="h5-ptr__label">
          {refreshing ? (
            <><LoadingOutlined spin /> 刷新中…</>
          ) : ready ? (
            "释放刷新"
          ) : (
            "下拉刷新"
          )}
        </span>
      </div>
      {children}
    </div>
  );
}
