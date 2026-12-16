import { useEffect, useLayoutEffect, useRef } from "react";
import type { NormalizedError } from "@/shared/api/client";

/** 同一金额可在两张表编辑，校验失败优先定位刚刚输入的那一格。 */
export function useH5OrderEditScroll(active: boolean, error?: NormalizedError | null) {
  const ref = useRef<HTMLDivElement>(null);
  const lastInput = useRef<EventTarget | null>(null);
  useLayoutEffect(() => {
    const editor = ref.current;
    if (!active || !editor) return;
    editor.scrollIntoView({ block: "start", behavior: "instant" });
    const remember = (event: Event) => { lastInput.current = event.target; };
    editor.addEventListener("input", remember);
    return () => {
      editor.removeEventListener("input", remember);
      lastInput.current = null;
    };
  }, [active]);

  useEffect(() => {
    const editor = ref.current;
    if (!editor || !error) return;
    const frame = requestAnimationFrame(() => {
      const fields = Array.from(editor.querySelectorAll<HTMLElement>('[aria-invalid="true"], .ant-form-item-has-error'))
        .filter(node => !node.closest('[hidden], .ant-form-item-hidden, input[type="hidden"]'));
      const field = fields.find(node => node === lastInput.current) ?? fields[0];
      const target = field?.closest<HTMLElement>(".ant-table-cell") ?? field ?? editor.querySelector<HTMLElement>(":scope > .ui-error-banner");
      if (!target) return;
      for (let parent = target.parentElement; parent && parent !== editor; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target.scrollIntoView({ block: "center", inline: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [error]);
  return ref;
}
