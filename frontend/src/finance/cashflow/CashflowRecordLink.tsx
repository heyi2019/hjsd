import { DetailLoading } from "@/shared/ui/PageLoading";
import { CashflowProof } from "@/finance/shared/ProofGallery";
import { ArrowRightOutlined, TransactionOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./CashflowRecordLink.css";
import { Alert, Descriptions, Space } from "antd";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import type { Cashflow } from "@/shared/api/types/finance";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { CASHFLOW_CATEGORY_LABEL } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useSession } from "@/shared/state/session";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { ErrorBanner, MoneyText, PermissionButton } from "@/shared/ui";
import { lazyPage } from "@/shared/reload/moduleRecovery";
import { ModalLoading } from "@/shared/ui/modals/ModalLoading";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";

const TransferRepairModal = lazyPage(() => import("../transfers/TransferRepairModal").then(m => ({ default: m.TransferRepairModal })));
const CapitalCorrectionModal = lazyPage(() => import("../studio/CapitalCorrectionModal").then(m => ({ default: m.CapitalCorrectionModal })));

type RecordRef = { number: string; poolId: number; poolName: string };
type RecordActions = { onTransferRepaired?: () => void; onCapitalChanged?: () => void };

export function CashflowRecordModal({ number, poolId, poolName, close, presentation, onTransferRepaired, onCapitalChanged }: RecordRef & RecordActions & {
  close: () => void;
  presentation?: { wrapClassName: string; title: ReactNode; backIcon: ReactNode };
}) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [action, setAction] = useState<"edit" | "delete" | "repair">();
  const [selected, setSelected] = useState<RecordRef>();
  const active = selected ?? { number, poolId, poolName };
  const { number: activeNumber, poolId: activePool } = active;
  const session = useRequestSession(activeNumber);
  const { isVisible } = useListViewColumns("CASHFLOW");
  const [loaded, setRow] = useState<Cashflow>();
  const row = loaded?.flow_no === activeNumber && loaded.pool_id === activePool ? loaded : undefined;
  const [error, setError] = useState<NormalizedError>();
  const read = useCallback(async () => {
    const { token, signal } = session.startRead();
    setError(undefined);
    setRow(undefined);
    try {
      const page = await cashflowsApi.list({ pool_id: activePool, flow_no: activeNumber, limit: 1, offset: 0 }, signal);
      const record = page?.items?.[0];
      if (page?.total !== 1 || record?.flow_no !== activeNumber || record.pool_id !== activePool) {
        throw new Error("当前可见范围内查不到这笔流水");
      }
      if (session.isCurrent(token)) setRow(record);
    } catch (cause) {
      if (session.isCurrent(token)) setError(normalizeError(cause));
    }
  }, [activeNumber, activePool, session]);
  useEffect(() => { void read(); }, [read]);
  const repairable = row && onTransferRepaired && can("finance.transfer") && can("cashflow.read")
    && row.source_type === "TRANSFER" && row.transfer_pair_state === "missing" && row.source_id?.trim()
    && !row.is_reversed && (row.direction === "IN" || row.direction === "OUT")
    && ["amount", "direction", "pool_name", "occurred_on"].every(isVisible);
  const capital = row && onCapitalChanged && can("investment.read") && can("cashflow.read.studio")
    && row.ledger_type === "STUDIO" && row.source_type === "MANUAL" && row.entry_source !== "PAYROLL"
    && !row.is_reversed && row.order_id == null && (
      (row.category === "投资款" && row.direction === "IN" && can("studio.invest")) ||
      (row.category === "利润提取" && row.direction === "OUT" && can("studio.withdraw")));
  const back = () => setAction(undefined);
  if (action === "repair" && repairable && onTransferRepaired) {
    return <ModalLoading title="划转补录" onCancel={back}>
      <TransferRepairModal key={row.flow_no} row={row} poolName={active.poolName}
        onClose={back} onSaved={() => { close(); onTransferRepaired(); }} />
    </ModalLoading>;
  }
  if ((action === "edit" || action === "delete") && capital && onCapitalChanged &&
      can(action === "edit" ? "studio.update" : "studio.delete")) {
    return <ModalLoading title="资本收支更正" onCancel={back}>
      <CapitalCorrectionModal key={row.flow_no} mode={action} row={row} onClose={back}
        onChanged={() => { close(); onCapitalChanged(); }} />
    </ModalLoading>;
  }
  const peer = row?.transfer_pair_state === "paired" ? row.transfer_peer : undefined;
  const sides = row && peer ? [
    { flow_no: row.flow_no, pool_name: active.poolName, amount: row.amount, direction: row.direction, pool_id: row.pool_id },
    peer,
  ].sort((left, right) => right.direction.localeCompare(left.direction)) : [];
  const selectSide = (side: NonNullable<Cashflow["transfer_peer"]>) =>
    setSelected({ number: side.flow_no, poolId: side.pool_id, poolName: side.pool_name });
  const showDirection = isVisible("direction");
  const issue = row?.transfer_pair_state && row.transfer_pair_state !== "paired" && {
      missing: "缺少配对流水", restricted: "对方流水不在可见范围",
      ambiguous: row.transfer_pair_issue ? {
        amount: "划转两侧金额不一致，请核对原始凭证",
        date: "划转两侧日期不一致，请核对原始凭证",
        deleted: "划转含已删除流水，请人工核查，不可补录",
      }[row.transfer_pair_issue] : "划转配对异常",
  }[row.transfer_pair_state];
  return <BusinessActionModal open title={presentation?.title ?? "流水详情"}
    desktopPresentation={{ icon: <TransactionOutlined aria-hidden /> }} wrapClassName={presentation?.wrapClassName}
    size="compact" onCancel={close}
    footer={<Space wrap>
      <button type="button" className="funds-detail-link" onClick={close}>{presentation?.backIcon}返回原记录</button>
      {repairable && <PermissionButton permission="finance.transfer" type="primary" onClick={() => setAction("repair")}>补录对端流水</PermissionButton>}
      {capital && <PermissionButton permission="studio.update" type="primary" onClick={() => setAction("edit")}>编辑{row.category}</PermissionButton>}
      {capital && <PermissionButton permission="studio.delete" danger onClick={() => setAction("delete")}>删除{row.category}</PermissionButton>}
    </Space>}>
    <ErrorBanner error={error} onRetry={read} />
    {row && peer && (mobile ? <div className="finance-transfer-pair" aria-label="划转两侧流水">
      {sides.map(side =>
        <div key={side.flow_no}><strong>{side.direction === "OUT" ? "划出" : "划入"}</strong>
          {isVisible("pool_name") && <span>{side.pool_name}</span>}
          {isVisible("amount") && <MoneyText value={side.amount} yuan />}
          {isVisible("flow_no") && (side.flow_no === row.flow_no ? <span>{side.flow_no}</span> :
            <button className="funds-detail-link" type="button" onClick={() => selectSide(side)}>{side.flow_no}</button>)}
        </div>)}
    </div> : <div className="transfer-record-pair" role="group" aria-label="划转两侧流水">
      {sides.map(side => {
        const current = side.flow_no === activeNumber;
        const outgoing = side.direction === "OUT";
        const label = showDirection ? (outgoing ? "转出" : "转入") : "流水";
        return <div key={side.flow_no} className="transfer-record-side" aria-current={current}>
          <div className="transfer-record-heading">
            <strong>{label}</strong>
            {current && <span>当前查看</span>}
          </div>
          {isVisible("pool_name") && <span>{side.pool_name}</span>}
          {isVisible("amount") && <MoneyText value={side.amount} yuan strong tone={showDirection ? (outgoing ? "expense" : "income") : "plain"} />}
          {isVisible("flow_no") && <div className="transfer-record-number">
            {current ? <span>{side.flow_no}</span> :
              <button className="funds-detail-link" type="button" onClick={() => selectSide(side)}>{side.flow_no}</button>}
            <CopyableValue inline buttonOnly label={showDirection ? label + "流水号" : "流水号"} value={side.flow_no} />
          </div>}
        </div>;
      })}
      {showDirection && <ArrowRightOutlined aria-hidden className="transfer-record-arrow" />}
    </div>)}
    {issue && (mobile ? <p>{issue}</p> : <Alert className="transfer-record-warning" showIcon
      type={row?.transfer_pair_state === "restricted" ? "info" : "warning"} message={issue} />)}
    {row ? <Descriptions className={!mobile && row.source_type === "TRANSFER" ? "transfer-record-details" : undefined} column={1} size="small" items={[
      { key: "flow_no", label: "流水号", children: <CopyableValue inline label="流水编号" value={row.flow_no} /> },
      { key: "pool_name", label: "资金账户", children: active.poolName },
      { key: "occurred_on", label: "日期", children: row.occurred_on },
      { key: "direction", label: "收支", className: row.is_reclassification ? undefined : row.direction === "IN" ? "cashflow-record__in" : "cashflow-record__out",
        children: row.is_reclassification ? "押金损失（不重复扣款）" : row.direction === "IN" ? "收入" : "支出" },
      { key: "amount", label: "金额", children: <MoneyText value={row.amount} yuan strong
        tone={!mobile && row.source_type === "TRANSFER" && showDirection ? (row.direction === "IN" ? "income" : "expense") : "plain"} /> },
      { key: "proof_files", label: row.source_type === "TRANSFER" ? "划转凭证" : "支付凭证",
        children: <CashflowProof number={row.flow_no} studio={row.ledger_type === "STUDIO"} files={row.proof_files} /> },
      { key: "category", label: "类别", children: CASHFLOW_CATEGORY_LABEL[row.category] ?? row.category },
      { key: "operator", label: "操作人", children: row.operator || "—" },
      { key: "note", label: "备注", className: "cashflow-record__note", children: row.note || "—" },
    ].filter(field => isVisible(field.key))} /> : !error && <DetailLoading message="正在读取流水…" />}
  </BusinessActionModal>;
}

export function CashflowRecordLink({ studio, copyLabel, ...record }: RecordRef & RecordActions & { studio?: boolean; copyLabel?: string }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const allowed = studio ? can("cashflow.read.studio") : can("cashflow.read") || can("cashflow.read.studio");
  return <>
    {allowed ? <button type="button" className="funds-detail-link" onClick={() => setOpen(true)}>{record.number}</button> : record.number}
    {copyLabel && <CopyableValue inline buttonOnly label={copyLabel} value={record.number} />}
    {allowed && open && <CashflowRecordModal {...record} close={() => setOpen(false)} />}
  </>;
}
