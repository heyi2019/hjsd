import { useEffect, useRef, useState } from "react";
import { type ProofCheck, proofChecksApi } from "@/shared/api/proofChecks.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { inboxHeadStart } from "./inboxEntry";
import { summaryHeadStart } from "../overview/summaryEntry";

export function useProofReminders(enabled: boolean, owner: string, reviewed = false) {
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState(new Set<string>());
  const [failed, setFailed] = useState<string>();
  const request = useLatestRequest();
  const [result, setResult] = useState<{ owner: string; items: ProofCheck[]; total: number }>();
  useEffect(() => {
    setResult(undefined);
    setPending(new Set());
    if (!enabled) return;
    setFailed(undefined);
    const refresh = () => {
      if (busy.current.size) return;
      const { token, signal } = request.startRead();
      void proofChecksApi.list({ reviewed, offset: 0, limit: 10 }, signal).then(page => {
        if (request.isCurrent(token) && !busy.current.size) setResult({ owner, ...page });
      }).catch(() => { /* 同一工作室后台刷新失败时保留已展示的消息。 */ });
    };
    // 首页凭证让行首批消息，无消息权限时仅等待汇总。主动刷新和已核对列表不等待。
    const wait = reviewed ? undefined : inboxHeadStart() ?? summaryHeadStart();
    if (wait) {
      const token = request.current();
      void wait.then(() => { if (request.isCurrent(token)) refresh(); });
    } else {
      refresh();
    }
    const resume = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      request.invalidate();
    };
  }, [enabled, owner, request, reviewed]);
  const readKey = (row: ProofCheck) => owner + row.version;
  const open = async (row: ProofCheck, navigate: () => void) => {
    if (row.read_at) return navigate();
    const key = readKey(row);
    if (busy.current.has(key)) return;
    if (!busy.current.size) request.invalidate();
    const token = request.current();
    setFailed(undefined);
    busy.current.add(key);
    setPending(new Set(busy.current));
    try {
      const readAt = await proofChecksApi.markRead(row);
      if (!readAt) throw new Error("缺少已读时间");
      if (!request.isCurrent(token)) return;
      setResult(page => page?.owner === owner ? { ...page, items: page.items.map(item =>
        item.version === row.version && item.flow_no === row.flow_no ? { ...item, read_at: readAt } : item) } : page);
    } catch {
      if (!request.isCurrent(token)) return;
      setFailed(row.flow_no);
      void appMessage.error("未能保存已读状态，请点击该消息重试。");
      return;
    } finally {
      busy.current.delete(key);
      if (request.isCurrent(token)) setPending(new Set(busy.current));
    }
    if (request.isCurrent(token)) navigate();
  };
  return enabled && result?.owner === owner ? { ...result, open, isPending: (row: ProofCheck) => pending.has(readKey(row)), failed } : undefined;
}
