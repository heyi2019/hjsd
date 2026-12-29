import { useCallback, useState, type ReactNode } from "react";
import { FormDraftContext } from "@/shared/forms/useFormDraft";
import { SettingsLeaveGuard } from "../shared/SettingsLeaveGuard";

export function ConfigDraftGuard({ children }: { children: ReactNode }) {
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
  return <FormDraftContext.Provider value={register}>
    <SettingsLeaveGuard dirty={names.length > 0} discard={() => setDrafts({})}
      description={names.join("、") + "尚未保存，离开配置中心会丢失本次修改。"} />
    {children}
  </FormDraftContext.Provider>;
}
