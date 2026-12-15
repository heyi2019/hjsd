import type { ReactNode } from "react";

/** 桌面卡片内的紧凑标题，可同时显示帮助入口。 */
export function CompactPanelHeading({ children, as: Element = "strong" }: { children: ReactNode; as?: "strong" | "span" }) {
  return <Element className="ui-compact-panel-heading">{children}</Element>;
}
