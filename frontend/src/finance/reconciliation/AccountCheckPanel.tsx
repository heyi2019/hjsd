import { Card, Collapse, Descriptions, Flex } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import type { AccountCheckResult } from "../../shared/api/types/finance";
import { isDecimalString } from "../../shared/lib/money";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";

const fields = [
  ["opening", "期初余额"], ["inflow", "流入"], ["outflow", "流出"],
  ["transfer_in", "转入"], ["transfer_out", "转出"], ["adjustment", "余额校准"],
  ["calculated_balance", "推算余额"], ["system_balance", "系统余额"], ["difference", "差额"],
] as const;

export function AccountCheckPanel({ active }: { active: boolean }) {
  const request = useRecoverableQuery(active);
  const [data, setData] = useState<AccountCheckResult>();
  const [error, setError] = useState<NormalizedError | null>(null);
  const reload = useCallback(async () => {
    const token = request.start();
    setData(undefined);
    setError(null);
    try {
      const result = await reconciliationsApi.internalCheck();
      if (!result?.start || !result.as_of || !Array.isArray(result.items) || !result.items.every(row =>
        row?.pool_name && Number.isSafeInteger(row.pool_id) && Number.isSafeInteger(row.flow_count)
        && typeof row.matched === "boolean" && Array.isArray(row.invalid_transfer_flows)
        && fields.every(([key]) => isDecimalString(row[key])))) throw new Error("账户核对数据不完整");
      if (request.isCurrent(token)) setData(result);
    } catch (err) {
      if (!request.isCurrent(token)) return;
      request.onFailure(token, err, reload);
      setError(normalizeError(err));
    }
  }, [request]);
  useEffect(() => { if (active) void reload(); }, [active, reload]);
  const loading = !active || (!data && !error);
  return <Card className="account-check-panel" title="账户自动核对" size="small" extra={<PermissionButton permission="finance.read" loading={loading} onClick={reload}>重新核对</PermissionButton>}>
    <ErrorBanner error={error} />
    {active && data && <Flex vertical gap="small">
      <p className="muted">{data.start} 至 {data.as_of} · 仅核对系统内流水与余额。实际余额有差异时，可在新增对账中校准。</p>
      {data.items.length === 0 ? "暂无可见账户" : <Collapse items={data.items.map(row => ({
        key: String(row.pool_id),
        label: <Flex align="center" wrap gap="small">
          <strong>{row.pool_name}</strong>
          <MoneyText value={row.system_balance} />
          <StatusTag status={row.matched ? "MATCHED" : "OPEN"} color={row.matched ? "success" : "warning"} label={row.matched ? "账内一致" : "需核查"} />
          <span className="muted">{row.flow_count} 笔流水</span>
        </Flex>,
        children: <>
          <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }} items={fields.map(([key, label]) =>
            ({ key, label, children: <MoneyText value={row[key]} /> }))} />
          {row.invalid_transfer_flows.length > 0 && <p>划转配对异常：{row.invalid_transfer_flows.join("、")}</p>}
        </>,
      }))} />}
    </Flex>}
  </Card>;
}
