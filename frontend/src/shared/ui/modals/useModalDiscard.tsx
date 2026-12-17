import type { ModalProps } from "antd";
import { useLayoutEffect, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";

/** 二次确认和业务弹窗同级。只在用户要求关闭时检查草稿，保存成功由调用方关闭。 */
export function useModalDiscard(open: boolean | undefined, busy: boolean,
  cancel: ModalProps["onCancel"], changed: () => boolean, target?: unknown) {
  const [pending, setPending] = useState<{ close: () => void }>();
  useLayoutEffect(() => setPending(undefined), [open, target]);
  const requestClose: ModalProps["onCancel"] = event => {
    if (busy || !cancel) return;
    if (!changed()) cancel(event);
    else setPending({ close: () => cancel(event) });
  };
  const confirmation = open && pending && <ConfirmDialog open title="放弃未保存的修改？"
    description="关闭后，本次修改将丢失。" danger okText="放弃修改" cancelText="继续编辑"
    onCancel={() => setPending(undefined)}
    onConfirm={async () => {
      setPending(undefined);
      if (!busy) pending.close();
    }} />;
  return { requestClose, confirmation };
}
