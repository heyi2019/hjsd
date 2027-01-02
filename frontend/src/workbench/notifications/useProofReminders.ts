import { useEffect, useRef, useState } from "react";
import { type ProofCheck, proofChecksApi } from "@/shared/api/proofChecks.api";
import { captureReadScope } from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { inboxHeadStart } from "./inboxEntry";
import { summaryHeadStart } from "../overview/summaryEntry";

export function useProofReminders(enabled: boolean, owner: string, reviewed = false, paused = false, version = 0) {
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState(new Set<string>());
  const [failed, setFailed] = useState<string>();
  const request = useLatestRequest();
  const [result, setResult] = useState<{ owner: string; current: () => boolean; preview: boolean; items: ProofCheck[]; total: number }>();
  useEffect(() => {
    setPending(new Set());
    // H5 离开工作台时冻结同范围的凭证行，避免回访先让普通消息占位再整体下移。
    if (!enabled) { setResult(undefined); return; }
    if (paused) {
      setResult(page => page?.owner === owner && page.current() ? { ...page, preview: true } : undefined);
      return;
    }
    setResult(page => page?.owner === owner && page.preview && page.current() ? page : undefined);
    setFailed(undefined);
    const refresh = () => {
      if (busy.current.size) return;
      const { token, signal } = request.startRead();
      const current = captureReadScope();
      void proofChecksApi.list({ reviewed, offset: 0, limit: 10 }, signal).then(page => {
        if (request.isCurrent(token) && !busy.current.size) setResult({ owner, current, preview: false, ...page });
      }).catch(() => {
        if (request.isCurrent(token)) setResult(page => page?.preview ? undefined : page);
      });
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
  }, [enabled, owner, request, reviewed, paused, version]);
  const readKey = (row: ProofCheck) => owner + row.version;
  const open = async (row: ProofCheck, navigate: () => void) => {
    if (result?.preview) return;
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
  if (!enabled || paused || result?.owner !== owner || (result.preview && !result.current())) return;
  return { ...result, open, isPending: (row: ProofCheck) => result.preview || pending.has(readKey(row)), failed };
}
