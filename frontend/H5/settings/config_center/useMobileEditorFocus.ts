import { useCallback, useRef } from "react";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";

export function useMobileEditorFocus<T extends HTMLElement>() {
  const mobile = useMobileViewport();
  const editorRef = useRef<T>(null);
  const focusEditor = useCallback(() => {
    if (!mobile) return;
    requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.scrollIntoView?.({ block: "start" });
    });
  }, [mobile]);
  return { editorRef, focusEditor };
}
