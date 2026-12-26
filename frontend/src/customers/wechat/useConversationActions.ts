import { downloadBlob } from "../../shared/api/download";
import { wechatApi, type WechatConversation } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useModalErrorScroll } from "../../shared/hooks/useModalErrorScroll";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { collectorBridge } from "../../shared/api/wechatCollector.api";

import { useConversationDraft } from "./useConversationDraft";

export function useConversationActions(active: boolean, canReadCustomers: boolean,
  target: WechatConversation | null, setTarget: (target: WechatConversation) => void,
  assistantSession: string, load: () => Promise<void>) {
  const {
    followupDirty, setFollowupDirty, followupPendingRef, followupPending, setFollowupPending,
    customerSearch, options, knownCustomers, setKnownCustomers, customerIds, setCustomerIds, customerError,
    setCustomerError, knownCustomersRequest, selectedCustomerIds, associationDirty
  } = useConversationDraft(active, canReadCustomers, target);
  const detailSession = useRequestSession(target?.id ?? null);
  const action = useAsyncAction();
  const chatErrorRef = useModalErrorScroll(action.error);
  const replyAction = useAsyncAction();
  const openReply = () => {
    if (!target?.can_manage || !assistantSession) return;
    const token = detailSession.current();
    void replyAction.run(async () => {
      try {
        const result = await collectorBridge.command<{ queued: boolean }>(assistantSession, "open_reply", { conversation_id: target.id });
        if (!result?.queued) throw new Error("助手未响应");
      } catch {
        if (detailSession.isCurrent(token)) throw new Error("未能打开 AI 小窗，请更新微信助手并重新连接。");
      }
    });
  };
  const exportAction = useAsyncAction();
  const save = async () => {
    if (!canReadCustomers || !target?.can_manage || followupPendingRef.current || followupDirty) return;
    const id = target.id; const token = detailSession.current();
    await action.run(async () => { const result = await wechatApi.linkCustomers(id, customerIds, target.customer_ids); if (detailSession.isCurrent(token)) { setCustomerIds(result.customer_ids); setTarget({ ...target, customer_ids: result.customer_ids }); await load(); } });
  };

  const exportChat = async () => {
    if (!target) return;
    const id = target.id; const token = detailSession.current();
    await exportAction.run(async () => { const blob = await wechatApi.exportConversation(id); if (detailSession.isCurrent(token)) downloadBlob(blob, `微信聊天-${id}.json`); });
  };
  const exportAnalyses = async () => {
    if (!target) return;
    const id = target.id; const token = detailSession.current();
    await exportAction.run(async () => { const blob = await wechatApi.exportAnalyses(id); if (detailSession.isCurrent(token)) downloadBlob(blob, `微信分析-${id}.json`); });
  };

  return {
    followupDirty, setFollowupDirty, followupPendingRef, followupPending, setFollowupPending,
    customerSearch, options, knownCustomers, setKnownCustomers, customerIds, setCustomerIds,
    customerError, setCustomerError, knownCustomersRequest, selectedCustomerIds, associationDirty,
    detailSession, action, chatErrorRef, replyAction, openReply, exportAction, save, exportChat,
    exportAnalyses
  };
}
