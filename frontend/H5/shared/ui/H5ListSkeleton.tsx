import { Skeleton } from "antd";
import "./H5PullToRefresh.css";

/**
 * 移动端列表骨架屏：loading 时替代 Spin，给出「卡片即将加载」的视觉预期，
 * 比单一 Spin 更接近真实内容形态，弱网下感知更流畅。
 */
export function H5ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="h5-list-skeleton" role="status" aria-label="正在加载">
      {Array.from({ length: rows }).map((_, index) => (
        <div className="h5-list-skeleton__card" key={index}>
          <Skeleton active title={{ width: "40%" }} paragraph={{ rows: 2 }} />
        </div>
      ))}
    </div>
  );
}
