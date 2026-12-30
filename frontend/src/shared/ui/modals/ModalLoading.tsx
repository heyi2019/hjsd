import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { createPortal } from "react-dom";
import { Button } from "antd";
import { Suspense, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ErrorBoundary } from "../ErrorBoundary";
import { DetailLoading } from "../PageLoading";

// 首次打开才等待。重试或后台刷新时保留已挂载的表单和草稿。
export function useOpeningWait(key: string | undefined, pending: boolean, layoutScope: string) {
  const shown = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!key || !pending) shown.current = key;
  }, [key, pending]);
  const waiting = !!key && shown.current !== key && pending;
  // 表单暂未挂载时并行准备布局。实际弹窗仍按同一 GET 键读取，失败时正常重试。
  useEffect(() => {
    if (waiting) void Promise.resolve(orderFormFieldsApi.deviceLayouts(layoutScope)).catch(() => undefined);
  }, [waiting, layoutScope]);
  return waiting;
}

export function OpeningStatus({ title, onCancel, immediate, message = "正在读取资料…" }: {
  title: string; onCancel: () => void; message?: string; immediate?: boolean;
}) {
  useLayoutEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onCancel();
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [onCancel]);
  return createPortal(<div className="opening-status" data-immediate={immediate || undefined}>
    <span>{title}…</span>
    <DetailLoading compact message={message} />
    <Button type="link" onClick={onCancel}>取消</Button>
  </div>, document.body);
}

export function ModalLoading({ title, onCancel, children, immediate }: {
  title: string;
  onCancel: () => void;
  children: ReactNode;
  immediate?: boolean;
}) {
  const fallback = <OpeningStatus immediate={immediate} title={title} onCancel={onCancel} message="正在打开…" />;
  return <ErrorBoundary name={title}><Suspense fallback={fallback}>{children}</Suspense></ErrorBoundary>;
}
