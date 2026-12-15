import { Collapse, type CollapseProps } from "antd";
import type { MouseEventHandler, ReactNode } from "react";
import { useH5Viewport } from "../hooks/useH5Viewport";
import "./H5Disclosure.css";

type DisclosureProps = {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
  desktopOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

// H5 首次渲染时收起。交给原生 details 管理点击和键盘操作，普通重渲染保留用户选择。
export function H5Disclosure({ summary, children, className, desktopOpen = false, onOpenChange }: DisclosureProps) {
  const mobile = useH5Viewport(desktopOpen);
  return <details className={className} open={desktopOpen && !mobile}
    onToggle={onOpenChange && (event => onOpenChange(event.currentTarget.open))}>
    <summary className="h5-detail-trigger">{summary}</summary>
    {children}
  </details>;
}

// 行内按钮由表格或业务页控制状态，保持现有点击和按需加载行为。
export function H5DisclosureButton({ expanded, onClick, className = "h5-detail-trigger", label, children }: {
  expanded: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  className?: string;
  label?: string;
  children?: ReactNode;
}) {
  const name = label ?? (children == null ? (expanded ? "收起详情" : "展开详情") : undefined);
  return <button type="button" className={className} aria-expanded={expanded} aria-label={name} onClick={onClick}>
    {children}
  </button>;
}

// 分组面板保留 antd 的键盘交互。桌面首项默认展开的设置不带入手机。
export function H5DisclosureGroup({ mobile, desktopOpenKey, className, ...props }: Pick<CollapseProps, "items" | "ghost" | "className"> & {
  mobile: boolean;
  desktopOpenKey?: string;
}) {
  const initial = mobile ? undefined : desktopOpenKey;
  return <Collapse {...props} key={initial} defaultActiveKey={initial ? [initial] : []}
    className={[className, mobile && "h5-record-collapse"].filter(Boolean).join(" ")} />;
}
