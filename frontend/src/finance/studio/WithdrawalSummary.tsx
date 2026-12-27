import { Form, type FormInstance } from "antd";
import { useEffect, useState } from "react";
import { cashflowsApi, type WithdrawalLimits } from "@/shared/api/cashflows.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner, MoneyText } from "@/shared/ui";

export function WithdrawalSummary({ form, flowId, writeError }: {
  form: FormInstance; flowId?: number; writeError: unknown;
}) {
  const poolId = Form.useWatch("pool_id", form);
  if (!poolId) return <p role="status">请选择资金账户查看可提金额</p>;
  return <AccountLimits key={`${poolId}:${flowId}`} poolId={poolId} flowId={flowId} writeError={writeError} />;
}

function AccountLimits({ poolId, flowId, writeError }: { poolId: number; flowId?: number; writeError: unknown }) {
  const [limits, setLimits] = useState<WithdrawalLimits>();
  const [error, setError] = useState<NormalizedError>();
  const [retry, setRetry] = useState(0);
  const session = useRequestSession(poolId);
  useEffect(() => {
    const { token, signal } = session.startRead();
    setError(undefined);
    setLimits(undefined);
    async function load() {
      try {
        const data = await cashflowsApi.withdrawalLimits(poolId, flowId, signal);
        if (session.isCurrent(token)) setLimits(data);
      } catch (reason) {
        if (session.isCurrent(token)) setError(normalizeError(reason));
      }
    }
    void load();
  }, [poolId, flowId, session, retry, writeError]);

  if (error) return <ErrorBanner error={error} onRetry={() => setRetry(value => value + 1)} />;
  return <section className="withdrawal-summary" aria-live="polite" aria-busy={!limits}>
    <dl>
      <div><dt>账户可用余额</dt><dd><MoneyText value={limits?.available} yuan emptyText="…" /></dd></div>
      <div><dt>累计未提取利润</dt><dd><MoneyText value={limits?.unwithdrawn_profit} yuan emptyText="…" /></dd></div>
      <div><dt>本次最大可提金额</dt><dd><MoneyText value={limits?.max_amount} yuan strong emptyText="…" /></dd></div>
    </dl>
    {flowId && <small>以上金额已排除原提取记录的影响。</small>}
  </section>;
}
