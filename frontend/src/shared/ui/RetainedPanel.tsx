import { memo, type ReactNode } from "react";

/** 激活和停用时传递最新属性，持续隐藏时跳过父级触发的列表重绘。
 * viewOnly 仅用于取数和弹窗之外的展示区，停用当帧即可跳过。 */
export const RetainedPanel = memo(function RetainedPanel({ children }: { active: boolean; viewOnly?: boolean; children: ReactNode }) {
  return <>{children}</>;
}, (before, after) => !after.active && (after.viewOnly === true || !before.active));
