import { useEffect, useState } from "react";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";

export function useProofCount(enabled: boolean, owner: string) {
  const request = useLatestRequest();
  const [result, setResult] = useState<{ owner: string; count: number }>();
  useEffect(() => {
    setResult(undefined);
    if (!enabled) return;
    const { token, signal } = request.startRead();
    void proofChecksApi.count(signal).then(count => {
      if (request.isCurrent(token)) setResult({ owner, count });
    }).catch(() => { /* 统计不可用时不显示异常笔数。 */ });
    return () => request.invalidate();
  }, [enabled, owner, request]);
  return enabled && result?.owner === owner ? result.count : 0;
}
