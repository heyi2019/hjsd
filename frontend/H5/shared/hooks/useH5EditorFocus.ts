import { useCallback, useLayoutEffect, useRef } from "react";
import { useH5Viewport } from "./useH5Viewport";

export function useH5EditorFocus<T extends HTMLElement>() {
  const mobile = useH5Viewport();
  const editorRef = useRef<T>(null);
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, [mobile]);
  const focusEditor = useCallback(() => {
    if (!mobile || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.scrollIntoView?.({ block: "start" });
    });
  }, [mobile]);
  return { mobile, editorRef, focusEditor };
}
