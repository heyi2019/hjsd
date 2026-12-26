import { useH5AdaptiveSheet } from "@h5/shared/hooks/useH5AdaptiveSheet";
import { h5Modal } from "@h5/shared/ui/modals/H5Modal";
import { useModalDiscard } from "./useModalDiscard";
import { Modal, type ModalProps } from "antd";
import { useState, useEffect, useRef } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DesktopMaximize } from "./desktop/DesktopModal";
import { focusFirstModalField } from "./focusFirstModalField";

type Props = ModalProps & {
  dirty?: boolean;
  h5Sheet?: "adaptive";
  /** AI 找号、微信会话由业务内容自行管理全屏状态。 */
  presentation: "notice" | "editor" | "detail" | "workspace";
};

/** 非登记类窗口，保留页面传入的标题节点、返回路径和权限操作。 */
export function FeatureModal({ presentation, dirty, h5Sheet, wrapClassName, open, width, ...props }: Props) {
  const mobile = useH5Viewport();
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const editor = presentation === "editor";
  const notice = presentation === "notice";
  const busy = !!props.confirmLoading;
  const { requestClose, confirmation } = useModalDiscard(open, busy, props.onCancel, () => !!dirty);
  const maximize = !mobile && presentation === "detail";
  useEffect(() => { if (!open || mobile) setExpanded(false); }, [open, mobile]);
  const template = mobile ? notice ? "h5-modal-confirm" : "h5-modal-feature"
    : notice ? "pc-modal-confirm" : editor ? "pc-modal-standard" : "pc-modal-feature";
  const sheet = mobile && h5Sheet && (editor || presentation === "detail")
    ? h5Modal(undefined, h5Sheet, false, false).filter(Boolean).join(" ") : undefined;
  useH5AdaptiveSheet(root, !!open && !!sheet);
  return <>
    <Modal {...props} open={open}
      width={mobile && !notice ? "100%" : width}
      maskClosable={editor || busy ? false : props.maskClosable}
      closable={busy ? false : props.closable}
      onCancel={requestClose}
      afterOpenChange={props.afterOpenChange ?? (visible => {
        if (visible && editor && !mobile) focusFirstModalField(root.current);
      })}
      wrapClassName={[template, sheet, wrapClassName, maximize && expanded && "pc-modal-expanded"].filter(Boolean).join(" ")}
      modalRender={content => <div ref={root}>
        {content}
        {maximize && <DesktopMaximize expanded={expanded} toggle={() => setExpanded(value => !value)} />}
      </div>}
    />
    {confirmation}
  </>;
}
