import type { InputRef } from "antd";
import { type RefObject, useCallback, useId, useLayoutEffect, useRef } from "react";

/** 页内编辑器会替换新增按钮，保存后表格也可能重建。按入口标识找回当前按钮。 */
export function useInlineEditorFocus(mobile: boolean, editor: string | null, busy: boolean, region?: RefObject<HTMLElement | null>) {
  const prefix = useId();
  const firstField = useRef<InputRef>(null);
  const previous = useRef<string | null>(null);
  const triggerId = useCallback((key: string) => mobile ? undefined : `${prefix}-${key}`, [mobile, prefix]);

  useLayoutEffect(() => {
    if (editor === null) return;
    const root = region?.current ?? firstField.current?.input?.form;
    if (!root) return;
    root.setAttribute("data-inline-editing", prefix);
    return () => {
      if (root.getAttribute("data-inline-editing") === prefix) root.removeAttribute("data-inline-editing");
    };
  }, [editor, prefix, region, mobile]);

  useLayoutEffect(() => {
    if (mobile) {
      previous.current = editor;
      return;
    }
    if (previous.current === editor) return;
    if (editor !== null) {
      previous.current = editor;
      const root = region?.current;
      const previousFocus = document.activeElement;
      const focusFirst = () => {
        if (document.activeElement !== previousFocus && document.activeElement !== document.body) return true;
        const input = firstField.current?.input ?? Array.from(root?.querySelectorAll<HTMLElement>(
          "input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), button[role=switch]:not(:disabled)",
        ) ?? []).find(field => field.tabIndex >= 0 && !field.closest("[hidden], [inert], [aria-hidden=true]")
          && !field.matches("[readonly]:not([role=combobox])") && field.checkVisibility?.({ visibilityProperty: true }) !== false);
        if (!input || input.matches(":disabled")) return false;
        input.scrollIntoView?.({ block: "center", inline: "nearest" });
        input.focus({ preventScroll: true });
        return true;
      };
      if (focusFirst() || !root) return;
      // 字段配置可能在编辑区展开后才到达。仅等待本次打开，避免刷新时重复聚焦。
      const observer = new MutationObserver(() => {
        if (focusFirst()) observer.disconnect();
      });
      observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
      return () => observer.disconnect();
    }
    // 保存后等待列表解除禁用；如果用户已转到其他控件，不再抢回焦点。
    if (busy) return;
    const trigger = document.getElementById(`${prefix}-${previous.current}`);
    previous.current = null;
    if (document.activeElement === document.body || region?.current?.contains(document.activeElement)
      || firstField.current?.input?.form?.contains(document.activeElement)) {
      trigger?.focus();
    }
  }, [mobile, editor, busy, prefix, region]);

  return { firstField, triggerId };
}
