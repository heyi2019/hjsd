import { useEffect, useState } from "react";
import { Alert } from "antd";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";

export function ProofReminder({ navigate }: { navigate: (path: string) => void }) {
  const request = useLatestRequest();
  const [count, setCount] = useState(0);
  useEffect(() => {
    const { token, signal } = request.startRead();
    void proofChecksApi.count(signal).then(value => {
      if (request.isCurrent(token)) setCount(value);
    }).catch(() => { /* 统计不可用时不报异常笔数，核对页可独立重试。 */ });
  }, [request]);
  return count > 0 ? <Alert type="warning" showIcon message={count + " 笔支付凭证异常待核实"}
    action={<LocalActionButton type="link" onView={() => navigate("/funds?tab=reconciliations&proof=all")}>去核对</LocalActionButton>} /> : null;
}
