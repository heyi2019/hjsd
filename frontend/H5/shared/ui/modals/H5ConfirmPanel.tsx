import { useRef, type ReactNode } from "react";
import type { ModalFuncProps } from "antd";
import { useH5AdaptiveSheet } from "../../hooks/useH5AdaptiveSheet";
import { useH5Viewport } from "../../hooks/useH5Viewport";
import { h5SheetClasses } from "./H5Modal";

// 命令式确认框由 antd 挂载，端别切换时保留原确认会话。
function H5ConfirmPanel({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useH5AdaptiveSheet(root, useH5Viewport());
  return <div ref={root}>{children}</div>;
}

export function adaptiveConfirm(options: ModalFuncProps): ModalFuncProps {
  return {
    ...options,
    wrapClassName: [options.wrapClassName, "h5-modal-confirm", ...h5SheetClasses].filter(Boolean).join(" "),
    modalRender: node => <H5ConfirmPanel>{options.modalRender?.(node) ?? node}</H5ConfirmPanel>,
  };
}
