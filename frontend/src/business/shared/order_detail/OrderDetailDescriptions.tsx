import { Descriptions } from "antd";
import { Children, isValidElement, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DesktopDetailFields, type DesktopDetailField } from "@/shared/ui/DesktopDetailFields";
import { DesktopOrderDetailContext } from "./DesktopOrderDetail";

/** 根据详情卡片本身的宽度调整字段列数，兼容表格展开行和可缩放弹窗。 */
export function OrderDetailDescriptions({ columns, children }: { columns: 1 | 2 | 3 | 4; children: ReactNode }) {
  const desktopExpanded = useContext(DesktopOrderDetailContext);
  if (desktopExpanded) {
    const fields: DesktopDetailField[] = Children.toArray(children).flatMap((item, index) => {
      if (!isValidElement<{ label: ReactNode; children: ReactNode; span?: number; className?: string }>(item)) return [];

      return [{
        key: item.key ?? String(index),
        label: item.props.label,
        value: item.props.children,
        className: item.props.className,
        span: columns === 1 ? "full" : item.props.span === 2 ? 2 : undefined,
      }];
    });
    return <DesktopDetailFields fields={fields} />;
  }
  if (columns === 1) return <Descriptions className="order-detail__meta-table" size="small" bordered column={1}>{children}</Descriptions>;
  return <OrderDetailDescriptionsTable columns={columns}>{children}</OrderDetailDescriptionsTable>;
}

function OrderDetailDescriptionsTable({ columns, children }: { columns: 2 | 3 | 4; children: ReactNode }) {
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
