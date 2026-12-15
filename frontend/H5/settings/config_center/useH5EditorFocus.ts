import { useCallback, useRef } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";

export function useH5EditorFocus<T extends HTMLElement>() {
  const mobile = useH5Viewport();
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
  return { mobile, editorRef, focusEditor };
}
