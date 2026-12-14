import type { ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./OverlayTitle.css";

/** 弹层由 Portal 挂载，桌面标题标记只随当前弹层出现。保留原有标题和操作节点。 */
export function OverlayTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  const mobile = useH5Viewport();
  return mobile ? children : <>
    <span className="desktop-overlay-icon" aria-hidden>{icon}</span>
    {children}
  </>;
}
