import type { ReactElement } from "react";
import "./TrainingField.css";

/** 反馈和训练面板共用的桌面标签，手机保留原控件及排列。 */
export function TrainingField({ mobile, label, children }: { mobile: boolean; label: string; children: ReactElement }) {
  return mobile ? children : <label><span>{label}</span>{children}</label>;
}
