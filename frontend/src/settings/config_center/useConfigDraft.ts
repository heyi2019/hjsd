import { useEffect, useState } from "react";
import { useFormDraft } from "@/shared/forms/useFormDraft";

// 页面退出由配置中心统一处理，页内切换只放弃当前编辑项。
export function useConfigDraft(label: string) {
  const [dirty, setDirty] = useState(false);
  const [next, setNext] = useState<() => void>();
  useFormDraft(label, dirty);
  const proceed = (action: () => void) => {
    if (dirty) setNext(() => action);
    else action();
  };
  useEffect(() => {
    if (!dirty) return;
    const handle = (event: MouseEvent) => {
      const target = event.target instanceof Element &&
        event.target.closest<HTMLElement>(".config-center__item[aria-pressed=false]");
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      setNext(() => () => requestAnimationFrame(() => target.click()));
    };
    document.addEventListener("click", handle, true);
    return () => document.removeEventListener("click", handle, true);
  }, [dirty]);
  const clear = () => { setDirty(false); setNext(undefined); };
  return { proceed, clear, dirty, setDirty, modified: () => setDirty(true), confirm: {
    open: dirty && !!next, onCancel: () => setNext(undefined),
    onConfirm: async () => { clear(); next?.(); },
  } };
}
