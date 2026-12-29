import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from "react";
import { SettingsLeaveGuard } from "../shared/SettingsLeaveGuard";

const DraftContext = createContext<(id: string, label?: string) => void>(() => {});

// 同一页可同时编辑多个区块。只登记区块名称，不存储密钥或用户输入。
export function useAiDraft(label: string, dirty: boolean) {
  const id = useId();
  const register = useContext(DraftContext);
  useLayoutEffect(() => {
    if (!dirty) return;
    register(id, label);
    return () => register(id);
  }, [id, register, dirty, label]);
}

export function AiDraftGuard({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const register = useCallback((id: string, label?: string) => {
    setDrafts(previous => {
      const next = { ...previous };
      if (label) next[id] = label;
      else delete next[id];
      return next;
    });
  }, []);
  const names = Object.values(drafts);
  return <DraftContext.Provider value={register}>
    <SettingsLeaveGuard dirty={names.length > 0} discard={() => setDrafts({})}
      description={names.join("、") + "尚未保存，离开后本次修改会丢失。"} />
    {children}
  </DraftContext.Provider>;
}
