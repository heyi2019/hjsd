import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** 脱离页面滚动与裁剪容器，保留调用方的权限、按钮顺序与提交状态。 */
export function H5ActionBar({ children, className }: { children: ReactNode; className?: string }) {
  return createPortal(
    <div className={["h5-action-bar", className].filter(Boolean).join(" ")}>{children}</div>,
    document.body,
  );
}
