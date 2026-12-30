import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { openOrderDetail, type OrderDetailRead, type OrderReportPreview } from "@/business/shared/order_detail/orderDetailRead";
import { cloneElement, forwardRef, useImperativeHandle, useState, type ReactElement } from "react";
import { OrderDetailDialog } from "./OrderDetailDialog";

export type OrderDetailHandle = { open: (id: number, reportPreview?: OrderReportPreview) => void };

type Props = {
  enabled?: boolean;
  onChanged: () => void;
  children?: ReactElement<{ open?: boolean }>;
};

// 单独管理详情开关，避免点击时重建来源列表。来源弹窗只切换可见性，保留分页和筛选。
export const OrderDetailLauncher = forwardRef<OrderDetailHandle, Props>(function OrderDetailLauncher({ onChanged, children, enabled = true }, ref) {
  const [read, setRead] = useState<OrderDetailRead | null>(null);
  const mobile = useH5Viewport();
  useImperativeHandle(ref, () => ({
    open: (id, reportPreview) => {
      if (enabled) openOrderDetail(id, next => setRead({ ...next, sourcePreview: reportPreview }), mobile);
    },
  }), [enabled, mobile]);
  const visible = enabled && read;
  return <>
    {children && visible ? cloneElement(children, { open: false }) : children}
    {visible && <OrderDetailDialog key={read.orderId} orderId={read.orderId} initialRead={read} onClose={() => setRead(null)} onChanged={onChanged} />}
  </>;
});
