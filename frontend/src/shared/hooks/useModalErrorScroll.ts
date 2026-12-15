import type { Alert } from "antd";
import { useLayoutEffect, useRef, type ComponentRef } from "react";
import type { NormalizedError } from "../api/client";

/** 桌面长表单提交失败时只滚动当前弹窗正文。字段校验仍由表单定位首个错误。 */
export function useModalErrorScroll(error?: NormalizedError | null) {
  const ref = useRef<ComponentRef<typeof Alert>>(null);
  const code = error?.code;
  const message = error?.message;
  useLayoutEffect(() => {
    if (!message || code === "FORM_VALIDATION") return;
    const alert = ref.current?.nativeElement;
    const body = alert?.closest<HTMLElement>(".ant-modal-body, .ant-drawer-body");
    // Portal 不在页面容器内，使用当前弹层标题上的桌面标记，避免影响 H5 及页面级错误条。
    if (!alert || !body?.parentElement?.querySelector(":scope > :is(.ant-modal-header, .ant-drawer-header) .desktop-overlay-icon")) return;
    const box = body.getBoundingClientRect();
    const notice = alert.getBoundingClientRect();
    if (!notice.height || (notice.top >= box.top && notice.bottom <= box.bottom)) return;
    // 提示紧跟在输入框下方时，尽量保留上方的字段，便于直接改正。
    const offset = Math.max(0, (box.height - notice.height) / 2);
    body.scrollTop = Math.max(0, body.scrollTop + notice.top - box.top - offset);
  }, [code, message]);
  return ref;
}
