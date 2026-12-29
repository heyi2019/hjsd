import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { wechatApi, type WechatConversation, type WechatMessage } from "@/shared/api/wechat.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";


export function useConversationMessages(active: boolean, target: WechatConversation | null) {
  const [messages, setMessages] = useState<WechatMessage[]>([]);
  const [messageTotal, setMessageTotal] = useState(0);
  const [messagePage, setMessagePage] = useState(1);
  const [messageSize, setMessageSize] = useState(100);
  const [messageError, setMessageError] = useState<NormalizedError | null>(null);
  const [messageLoading, setMessageLoading] = useState(false);
  // 消息翻页只替换聊天请求，保留同一会话的关联保存和导出操作。
  const messageRequest = useRequestSession(target?.id ?? null);
  const loadMessages = useCallback(() => {
    if (!active || !target) return;
    const { token, signal } = messageRequest.startRead(); setMessageLoading(true); setMessageError(null); setMessages([]);
    void wechatApi.messages(target.id, { limit: messageSize, offset: (messagePage - 1) * messageSize, order: "desc" }, signal).then((data) => {
      if (!messageRequest.isCurrent(token)) return;
      setMessageTotal(data.total);
      const lastPage = Math.max(1, Math.ceil(data.total / messageSize));
      if (messagePage > lastPage) {
        setMessagePage(lastPage);
        return;
      }
      setMessages(data.items);
    }).catch((err: unknown) => { if (messageRequest.isCurrent(token)) setMessageError(normalizeError(err)); })
      .finally(() => { if (messageRequest.isCurrent(token)) setMessageLoading(false); });
  }, [active, messageRequest, target?.id, messagePage, messageSize]);
  useEffect(() => { loadMessages(); return messageRequest.invalidate; }, [loadMessages, messageRequest]);
  return {
    messages, setMessages, messageTotal, setMessageTotal, messagePage, setMessagePage, messageSize,
    setMessageSize, messageError, setMessageError, messageLoading, messageRequest, loadMessages
  };
}
