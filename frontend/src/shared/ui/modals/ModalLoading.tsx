import { createPortal } from "react-dom";
import { Button } from "antd";
import { Suspense, useLayoutEffect, useRef, type ReactNode } from "react";
import { ErrorBoundary } from "../ErrorBoundary";
import { DetailLoading } from "../PageLoading";

// 首次打开才等待。重试或后台刷新时保留已挂载的表单和草稿。
export function useOpeningWait(key: string | undefined, pending: boolean) {
  const shown = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!key || !pending) shown.current = key;
  }, [key, pending]);
  return !!key && shown.current !== key && pending;
}

export function OpeningStatus({ title, onCancel, message = "正在读取资料…" }: {
  title: string; onCancel: () => void; message?: string;
}) {
  useLayoutEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onCancel();
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [onCancel]);
  return createPortal(<div className="opening-status">
    <span>{title}…</span>
    <DetailLoading compact message={message} />
    <Button type="link" onClick={onCancel}>取消</Button>
  </div>, document.body);
}

export function ModalLoading({ title, onCancel, children }: {
  title: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  const fallback = <OpeningStatus title={title} onCancel={onCancel} message="正在打开…" />;
  return <ErrorBoundary name={title}><Suspense fallback={fallback}>{children}</Suspense></ErrorBoundary>;
}
