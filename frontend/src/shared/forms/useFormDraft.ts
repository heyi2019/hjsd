import { createContext, useContext, useId, useLayoutEffect } from "react";

export const FormDraftContext = createContext<((id: string, label?: string) => void) | null>(null);

// 容器只登记草稿名称，表单值仍由编辑器持有。
export function useFormDraft(label: string, dirty: boolean) {
  const report = useContext(FormDraftContext);
  const id = useId();
  useLayoutEffect(() => {
    if (!report || !dirty) return;
    report(id, label);
    return () => report(id);
  }, [report, dirty, id, label]);
}
