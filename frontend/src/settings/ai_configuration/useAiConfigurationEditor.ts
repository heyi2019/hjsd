import { useLayoutEffect, useState } from "react";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useAiDraft } from "./AiDraftGuard";

export function useAiConfigurationEditor<T>(label: string, load: () => Promise<T>) {
  const resource = useSettingsResource(load);
  const [saved, setSaved] = useState<T | null>(null);
  const [editing, setEditing] = useState(false);
  const [changed, setChanged] = useState(false);
  const write = useAsyncAction();
  const session = useRequestSession(label);
  useLayoutEffect(() => { if (resource.data) setSaved(resource.data); }, [resource.data]);
  useAiDraft(label, editing && changed);
  const close = () => {
    setChanged(false);
    setEditing(false);
    write.clearError();
  };
  const commit = async (save: () => Promise<T>, onSaved: (value: T) => void) => {
    if (!editing || write.isPending() || resource.loading || resource.error) return;
    const token = session.start();
    await write.run(async () => {
      const result = await save();
      if (!session.isCurrent(token)) return;
      setSaved(result);
      close();
      onSaved(result);
    });
  };
  return { ...resource, saved, editing, setEditing, changed, setChanged, write, session, close, commit };
}
