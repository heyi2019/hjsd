import { useEffect, useMemo, useState } from "react";
import type { WechatConversation, WechatMessage } from "../../../shared/api/wechat.api";
import type { CollectorSenderNames } from "../sync/WechatCollectorControls";

function isInternalSender(sender: string) {
  return /^wxid_[A-Za-z0-9]+$/.test(sender) || /^ww[A-Za-z0-9_]*@qy_[a-z]+$/i.test(sender);
}

export function useWechatSenderNames(target: WechatConversation | null, messages: WechatMessage[]) {
  const [senderNames, setSenderNames] = useState<CollectorSenderNames | null>(null);
  const [unidentified, setUnidentified] = useState<{ conversationId: number; numbers: Map<string, number> } | null>(null);
  const selfSender = /^((?:wxid_)[A-Za-z0-9]+)_[0-9a-fA-F]{4}$/.exec(target?.account ?? "")?.[1];
  const senderLookup = useMemo(() => target && messages.length
    ? { account: target.account, senders: [...new Set(messages.map((item) => item.sender))].slice(0, 100) }
    : null, [target?.id, target?.account, messages]);

  useEffect(() => {
    if (!target) { setUnidentified(null); return; }
    const senders = [...new Set(messages.map((item) => item.sender))].filter((sender) => isInternalSender(sender) && sender !== selfSender).sort();
    setUnidentified((previous) => {
      const numbers = previous?.conversationId === target.id ? new Map(previous.numbers) : new Map<string, number>();
      for (const sender of senders) if (!numbers.has(sender)) numbers.set(sender, numbers.size + 1);
      return { conversationId: target.id, numbers };
    });
  }, [messages, selfSender, target?.id]);

  const displaySender = (sender: string) => {
    const name = senderNames && target?.account === senderNames.account ? senderNames.names.get(sender) : undefined;
    if (name && name !== sender) return name;
    if (sender === selfSender) return "我";
    if (sender === "SYSTEM") return "系统消息";
    if (target?.kind === "PRIVATE" && sender === target.source_id && target.name !== sender) return target.name;
    if (isInternalSender(sender)) {
      const number = unidentified && unidentified.conversationId === target?.id ? unidentified.numbers.get(sender) : undefined;
      return number ? `未识别发送人 ${number}` : "未识别发送人";
    }
    return sender;
  };

  return { senderLookup, setSenderNames, displaySender };
}
