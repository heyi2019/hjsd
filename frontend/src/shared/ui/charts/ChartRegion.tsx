import "./ChartRegion.css";
import { Skeleton } from "antd";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** 首屏按图表类型占位。再次加载时只复用同宽下的实测高度，不缓存业务数据。 */
export function ChartRegion({ loading, height = 320, children, bypass }: {
  loading: boolean; height?: number; bypass?: boolean; children?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const measured = useRef({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const update = () => {
      const width = node.offsetWidth;
      if (!width) return;
      if (loading) {
        const last = measured.current;
        node.style.setProperty("--chart-loading-height", (last.width === width ? last.height : height) + "px");
      } else if (node.offsetHeight) {
        measured.current = { width, height: node.offsetHeight };
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, height, bypass]);
  if (bypass) return <>{children}</>;
  return <div ref={root} className="ui-chart-region" aria-busy={loading}>
    {loading && <div className="ui-chart-placeholder" role="status" aria-label="正在加载数据">
      <Skeleton title={false} paragraph={{ rows: Math.max(1, Math.floor(height / 32)) }} />
    </div>}
    {children}
  </div>;
}
