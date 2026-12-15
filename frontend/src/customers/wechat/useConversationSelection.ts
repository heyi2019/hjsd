import { useLayoutEffect, useState, type SetStateAction } from "react";
import { normalizeError } from "@/shared/api/client";
import { wechatApi, type ConversationFilters } from "@/shared/api/wechat.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

export function useConversationSelection(filters: ConversationFilters, active: boolean) {
  const [selectedConversations, setIds] = useState<number[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const session = useRequestSession(active ? filters : null);

  useLayoutEffect(() => {
    setPending(false);
    setError("");
  }, [filters, active]);

  // 手动勾选与清空都优先于未完成的跨页选择，保留已经确认的跨页勾选。
  const setSelectedConversations = (next: SetStateAction<number[]>) => {
    session.invalidate();
    setPending(false);
    setError("");
    setIds(next);
  };

  const selectFiltered = async () => {
    if (!active || pending) return;
    const token = session.start();
    setPending(true);
    setError("");
    try {
      const ids = await wechatApi.manageableIds(filters);
      if (session.isCurrent(token)) setIds(ids);
    } catch (reason) {
      if (session.isCurrent(token)) setError(normalizeError(reason).message);
    } finally {
      if (session.isCurrent(token)) setPending(false);
    }
  };

  return { selectedConversations, setSelectedConversations, selectFiltered, pending, error };
}
