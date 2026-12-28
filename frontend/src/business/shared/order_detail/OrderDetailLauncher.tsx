import { cloneElement, forwardRef, useImperativeHandle, useState, type ReactElement } from "react";
import { OrderDetailDialog } from "./OrderDetailDialog";

export type OrderDetailHandle = { open: (id: number) => void };

type Props = {
  enabled?: boolean;
  onChanged: () => void;
  children?: ReactElement<{ open?: boolean }>;
};

// 单独管理详情开关，避免点击时重建来源列表。来源弹窗只切换可见性，保留分页和筛选。
export const OrderDetailLauncher = forwardRef<OrderDetailHandle, Props>(function OrderDetailLauncher({ onChanged, children, enabled = true }, ref) {
  const [orderId, setOrderId] = useState<number | null>(null);
  useImperativeHandle(ref, () => ({ open: setOrderId }), []);
  const visible = orderId != null && enabled;
  return <>
    {children && visible ? cloneElement(children, { open: false }) : children}
    {visible && <OrderDetailDialog orderId={orderId} onClose={() => setOrderId(null)} onChanged={onChanged} />}
  </>;
});
