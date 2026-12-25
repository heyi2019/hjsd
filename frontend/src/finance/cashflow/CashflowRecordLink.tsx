import { Descriptions, Spin } from "antd";
import { useCallback, useEffect, useState } from "react";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import type { Cashflow } from "@/shared/api/types/finance";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { CASHFLOW_CATEGORY_LABEL } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { useSession } from "@/shared/state/session";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";

type RecordRef = { number: string; poolId: number; poolName: string };

export function CashflowRecordModal({ number, poolId, poolName, close }: RecordRef & { close: () => void }) {
  const session = useRequestSession(number);
  const { isVisible } = useListViewColumns("CASHFLOW");
  const [row, setRow] = useState<Cashflow>();
  const [error, setError] = useState<NormalizedError>();
  const read = useCallback(async () => {
    const token = session.start();
    setError(undefined);
    setRow(undefined);
    try {
      const page = await cashflowsApi.list({ pool_id: poolId, flow_no: number, limit: 1, offset: 0 });
      const record = page?.items?.[0];
      if (page?.total !== 1 || record?.flow_no !== number || record.pool_id !== poolId) {
        throw new Error("当前可见范围内查不到这笔流水");
      }
      if (session.isCurrent(token)) setRow(record);
    } catch (cause) {
      if (session.isCurrent(token)) setError(normalizeError(cause));
    }
  }, [number, poolId, session]);
  useEffect(() => { void read(); }, [read]);
  return <BusinessActionModal open title="流水详情" size="compact" h5Sheet="adaptive" onCancel={close}
    footer={<button type="button" className="funds-detail-link" onClick={close}>返回原记录</button>}>
    <ErrorBanner error={error} onRetry={read} />
    {row ? <Descriptions column={1} size="small" items={[
      { key: "flow_no", label: "流水号", children: <CopyableValue inline label="流水编号" value={row.flow_no} /> },
      { key: "pool_name", label: "资金账户", children: poolName },
      { key: "occurred_on", label: "日期", children: row.occurred_on },
      { key: "direction", label: "收支", children: row.direction === "IN" ? "收入" : "支出" },
      { key: "amount", label: "金额", children: <MoneyText value={row.amount} yuan strong /> },
      { key: "category", label: "类别", children: CASHFLOW_CATEGORY_LABEL[row.category] ?? row.category },
      { key: "operator", label: "操作人", children: row.operator || "—" },
      { key: "note", label: "备注", children: row.note || "—" },
    ].filter(field => isVisible(field.key))} /> : !error && <Spin aria-label="正在读取流水" />}
  </BusinessActionModal>;
}

export function CashflowRecordLink({ studio, copyLabel, ...record }: RecordRef & { studio?: boolean; copyLabel?: string }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const allowed = studio ? can("cashflow.read.studio") : can("cashflow.read") || can("cashflow.read.studio");
  return <>
    {allowed ? <button type="button" className="funds-detail-link" onClick={() => setOpen(true)}>{record.number}</button> : record.number}
    {copyLabel && <CopyableValue inline buttonOnly label={copyLabel} value={record.number} />}
    {allowed && open && <CashflowRecordModal {...record} close={() => setOpen(false)} />}
  </>;
}
