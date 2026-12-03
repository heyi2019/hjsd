import { useRef } from "react";
import { useMobileViewport } from "../../shared/hooks/useMobileViewport";

export function useMobileEditorFocus<T extends HTMLElement>() {
  const mobile = useMobileViewport();
  const editorRef = useRef<T>(null);
  const focusEditor = () => {
    if (!mobile) return;
    requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      editor.scrollIntoView?.({ block: "start" });
    });
  };
  return { editorRef, focusEditor };
}
