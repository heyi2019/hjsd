import { CompressOutlined, ExpandOutlined, InfoCircleOutlined } from "@ant-design/icons";
import type { ModalProps } from "antd";
import type { ReactNode } from "react";
import type { DesktopLayout } from "../../../api/types/forms";
import "./DesktopModal.css";

export type DesktopPresentation = { icon: ReactNode; hint?: string; addCancel?: boolean; maximize?: boolean };
export type DesktopWidth = NonNullable<DesktopLayout["width"]>;

const sizes = [
  [5, 520, "1x5"], [10, 720, "2x5"], [15, 900, "3x5"],
  [19, 1080, "4x5"], [Infinity, 1200, "build-order"],
] as const;

export function desktopModal(count: number | undefined, compact: boolean, minimum?: DesktopWidth,
  layout?: DesktopLayout, explicit?: ModalProps["width"]) {
  const [, initial, grid] = sizes.find(([limit]) => (count ?? (compact ? 1 : 20)) <= limit) ?? sizes[4];
  const width = layout?.width ?? explicit ?? Math.max(initial, minimum ?? 0);
  const type = typeof width !== "number" ? "feature" : width <= 520 ? "simple" : width <= 900 ? "standard" : "complex";
  const classes = ["desktop-business-modal desktop-form-dialog", "pc-modal-" + type,
    count != null && "business-form-layout-" + grid, compact && "compact-form-modal",
    layout?.columns && "pc-modal-columns-" + layout.columns];
  return { width, classes, expandable: type === "complex" || type === "feature" };
}

export function desktopFooter(footer: ModalProps["footer"], presentation?: DesktopPresentation): ModalProps["footer"] {
  if (!presentation || footer === null || (!presentation.hint && !presentation.addCancel)) return footer;
  return (origin, controls) => <>
    {presentation.hint && <span className="desktop-form-dialog__hint"><InfoCircleOutlined aria-hidden />{presentation.hint}</span>}
    {presentation.addCancel && footer !== undefined && <controls.CancelBtn />}
    {typeof footer === "function" ? footer(origin, controls) : footer ?? origin}
  </>;
}

export function DesktopMaximize({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const label = expanded ? "还原窗口" : "最大化";
  return <button type="button" className="pc-modal-maximize" aria-label={label} title={label}
    aria-pressed={expanded} onClick={toggle}>
    {expanded ? <CompressOutlined aria-hidden /> : <ExpandOutlined aria-hidden />}
  </button>;
}
