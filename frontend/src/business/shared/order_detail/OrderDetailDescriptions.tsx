import { Descriptions } from "antd";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** 根据详情卡片本身的宽度调整字段列数，兼容表格展开行和可缩放弹窗。 */
export function OrderDetailDescriptions({ columns, children }: { columns: 3 | 4; children: ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => setWidth(element.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const availableColumns = width === null ? columns : width < 460 ? 1 : width < 850 ? 2 : width < 1100 ? 3 : 4;
  return <div ref={containerRef}>
    <Descriptions className="order-detail__meta-table" size="small" bordered column={Math.min(columns, availableColumns)}>
      {children}
    </Descriptions>
  </div>;
}
