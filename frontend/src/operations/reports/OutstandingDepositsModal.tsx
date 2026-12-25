import { useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { depositsApi } from "@/shared/api/deposits.api";
import type { Deposit } from "@/shared/api/types/finance";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useReport } from "./shared";

const columns: ColumnsType<Deposit> = [
  { key: "flow_no", title: "占用流水号", render: (_, row) => row.action_history?.find(action => action.action === "HOLD")?.flow_no ?? "—" },
  { key: "ledger_type", title: "押金性质", dataIndex: "ledger_type", render: value => value === "STUDIO" ? "工作室运营押金" : "业务押金" },
  { key: "party", title: "合作方", dataIndex: "counterparty_no", render: value => value ?? "待关联" },
  { key: "paid_on", title: "实缴日期", dataIndex: "paid_on" },
  { key: "held_as_of_today", title: "今日在押", dataIndex: "held_as_of_today", align: "right", render: value => <MoneyText value={value} /> },
];

export function OutstandingDepositsModal({ onClose }: { onClose: () => void }) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const { data, loading, error, reload } = useReport(() => depositsApi.page({
    outstanding_only: true, by_amount: true, limit: size, offset: (page - 1) * size,
  }), [page, size]);
  const correcting = usePageCorrection(page, size, data?.total, setPage, { includeMobile: true });
  return <BusinessActionModal open title="今日在押明细" onCancel={onClose} footer={null} width={760}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {data?.totals && <p>在押合计 <MoneyText value={data.totals.held} strong /></p>}
    <DataTable<Deposit> columns={columns} rows={data?.items ?? []} rowKey="id" loading={loading || correcting} loadFailed={!!error}
      h5Summary={["flow_no", "held_as_of_today", "ledger_type", "paid_on", "party"]} emptyText="当前无在押余额"
      controlledPaging page={page} pageSize={size} total={data?.total ?? 0}
      onPageChange={(next, nextSize) => { setSize(nextSize); setPage(nextSize === size ? next : 1); }} />
  </BusinessActionModal>;
}
