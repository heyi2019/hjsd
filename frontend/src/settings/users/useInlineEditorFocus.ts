import type { InputRef } from "antd";
import { useId, useLayoutEffect, useRef } from "react";

/** 页内编辑器会替换新增按钮，保存后表格也可能重建。按入口标识找回当前按钮。 */
export function useInlineEditorFocus(mobile: boolean, editor: string | null, busy: boolean) {
  const prefix = useId();
  const firstField = useRef<InputRef>(null);
  const previous = useRef<string | null>(null);
  const triggerId = (key: string) => mobile ? undefined : `${prefix}-${key}`;

  useLayoutEffect(() => {
    if (mobile) {
      previous.current = editor;
      return;
    }
    if (previous.current === editor) return;
    if (editor !== null) {
      previous.current = editor;
      const input = firstField.current?.input;
      input?.scrollIntoView?.({ block: "center", inline: "nearest" });
      input?.focus({ preventScroll: true });
      return;
    }
    // 保存后等待列表解除禁用；如果用户已转到其他控件，不再抢回焦点。
    if (busy) return;
    const trigger = document.getElementById(`${prefix}-${previous.current}`);
    previous.current = null;
    if (document.activeElement === document.body || firstField.current?.input?.form?.contains(document.activeElement)) {
      trigger?.focus();
    }
  }, [mobile, editor, busy, prefix]);

  return { firstField, triggerId };
}
