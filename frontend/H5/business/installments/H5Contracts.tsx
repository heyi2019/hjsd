import { periodLabel } from "@/business/installments/logic/schedule";
import { ConfigProvider, Drawer } from "antd";
import type { ColumnsType, ColumnType } from "antd/es/table";
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { ContractAction } from "@/business/installments/components/ContractRowActions";
import { ContractNumber } from "@/business/installments/components/ContractNumber";
import { ContractProgress } from "@/business/installments/components/ContractProgress";
import { ORDER_LEDGER_DETAIL_PATH } from "@/business/businessCenter";
import { generatePath, Link, useLocation, useNavigate } from "react-router-dom";
import type { Installment } from "@/shared/api/types/installments";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { MoneyText } from "@/shared/ui/MoneyText";
import { useSession } from "@/shared/state/session";
import { H5LedgerSummary } from "@h5/business/shared/order_detail/H5LedgerSummary";
import { RecordFields, fieldsOf, summaryFields } from "@h5/shared/ui/H5TableRecord";
import { H5DrawerHeader } from "@h5/shared/ui/H5Navigation";
import { H5DetailContent } from "@h5/shared/ui/H5DetailPage";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { h5ParentState } from "@h5/shared/ui/h5NavigationState";
import { H5CardButton, H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import { H5ActionMenu } from "@h5/shared/ui/H5Actions";
import "./H5Contracts.css";

function overdueLabel(period: number, down: string) {
  if (!Number.isInteger(period) || period < 0) return "最早逾期一期未收";
  return `${periodLabel(period, down).replace(/ /g, "")}逾期未收`;
}

export function H5RecoveryOrderLink({ orderId }: { orderId: number }) {
  const location = useLocation();
  return <Link to={generatePath(ORDER_LEDGER_DETAIL_PATH, { orderId: String(orderId) })}
    state={h5ParentState(location.pathname, location.search)}>查看新库存订单</Link>;
}

export function H5Contracts({ rows, columns, showProgress, contractActions: getContractActions, error, renderDetails, recoveryNotice, emptyText, ...list }: H5CardListProps<Installment> & {
  columns: ColumnsType<Installment>; contractActions: (row: Installment) => ContractAction[]; error: boolean;
  showProgress: boolean;
  emptyText: ReactNode;
  recoveryNotice?: { contractId: number; content: ReactNode } | null;
  renderDetails: (row: Installment) => ReactNode;
}) {
  const { loading, onReload } = list;
  const { can } = useSession();
  const titleId = useId();
  const location = useLocation();
  const navigate = useNavigate();
  const selectedId = typeof location.state?.h5ContractId === "number" ? location.state.h5ContractId : null;
  const open = (id: number) => navigate(
    { pathname: location.pathname, search: location.search },
    { state: { ...location.state, h5ContractId: id } },
  );
  const close = () => navigate(-1);
  const fields = fieldsOf(columns);
  const summary = summaryFields(fields, ["inst_no", "status", "party", "remaining"]);
  const identity = summaryFields(summary, ["party", "inst_no"]);
  const showNumber = identity.some(field => columnKey(field) === "inst_no");
  const statuses = summaryFields(summary, ["status"]);
  const amounts = summaryFields(summary, ["remaining"]).map(field => ({
    ...field, render: (_value: unknown, row: Installment) => <MoneyText value={row.remaining_receivable} yuan emptyText="—" />,
  }));
  const overdueAmount = (period: number, down: string): ColumnType<Installment> => ({
    key: "overdue_remaining", title: overdueLabel(period, down), render: (_value, row) => <MoneyText value={row.next_payment?.remaining_amount} yuan emptyText="—" />,
  });
  const overdueFields = (row: Installment): ColumnType<Installment>[] =>
    row.overdue_days == null || row.overdue_remaining == null ? [] : [
      { key: "overdue_days", title: "逾期天数", render: () => `${row.overdue_days} 天` },
      { key: "overdue_total", title: "累计逾期未收", render: () => <MoneyText value={row.overdue_remaining} yuan /> },
    ];
  const details = rows.find(row => row.id === selectedId);
  const openedContract = useRef<number | null>(null);
  useEffect(() => {
    if (selectedId === null || details) {
      openedContract.current = selectedId;
      return;
    }
    if (!loading && !error && openedContract.current === selectedId && recoveryNotice?.contractId !== selectedId) {
      openedContract.current = null;
      navigate(-1);
    }
  }, [details, error, loading, navigate, recoveryNotice?.contractId, selectedId]);
  const detailFields: ColumnType<Installment>[] = summary.map(field => {
    switch (columnKey(field)) {
      case "inst_no": return { ...field, render: (_value, contract) => <ContractNumber contract={contract} copyable /> };
      case "remaining": return { ...field, title: "剩余应收", render: (_value, contract) => <strong className="h5-contract-remaining">
        <MoneyText value={contract.remaining_receivable} yuan emptyText="—" />
      </strong> };
      default: return field;
    }
  });
  const next = details?.next_payment;
  if (details && next && amounts.length) {
    detailFields.push(
      { key: "next_due_on", title: next.is_overdue ? "逾期到期日" : "到期日", render: () => next.due_on },
      { key: "next_remaining", title: next.is_overdue ? overdueLabel(next.period_no, details.down_payment) : "本期未收", render: () => <MoneyText value={next.remaining_amount} yuan emptyText="—" /> },
    );
  }
  if (details && amounts.length) detailFields.push(...overdueFields(details));
  const otherFields = fields.filter(field => columnKey(field) !== "actions" && !summary.includes(field)).map(field => {
    if (columnKey(field) !== "order") return field;
    return { ...field, title: "订单号", render: (_value: unknown, contract: Installment) => {
      const orderId = contract.order.id ?? contract.order_id;
      const orderNo = contract.order.order_no;
      if (!can("order.read") || !orderNo || !Number.isSafeInteger(orderId) || orderId <= 0) return orderNo || "—";
      return <Link to={generatePath(ORDER_LEDGER_DETAIL_PATH, { orderId: String(orderId) })}
        state={h5ParentState(location.pathname, location.search)}>{orderNo}</Link>;
    } };
  });
  const actionColumn = fields.find(field => columnKey(field) === "actions");
  const actions = details && actionColumn ? getContractActions(details).filter(action => can(action.permission)) : [];
  return <>
    {selectedId === null && recoveryNotice?.content}
    <H5CardList {...list} rows={rows} label="分期合约列表" emptyText={emptyText}
      errorText={error ? "分期合约数据不可用" : undefined}>
      {(row, index) => <H5CardButton className="contract-h5-row" key={row.id} loading={loading} onOpen={() => open(row.id)}
        linkedLabel={showNumber && row.inst_no ? row.inst_no : "合约详情"}
        heading={identity.length > 0 && <RecordFields fields={identity} row={row} index={index} />}
        status={statuses.length > 0 && <RecordFields fields={statuses} row={row} index={index} />}>
        {amounts.length > 0 ? <RecordFields className="h5-card-meta" row={row} index={index}
          fields={row.next_payment?.is_overdue ? [...amounts, overdueAmount(row.next_payment.period_no, row.down_payment), ...overdueFields(row)] : amounts} /> : !identity.length && "合约详情"}
        {showProgress && <ContractProgress contract={row} emptyText={null} />}
      </H5CardButton>}
    </H5CardList>
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Drawer title={<H5DrawerHeader title="合约详情" titleId={titleId} parentLabel="分期与回款" onBack={close} />}
        aria-labelledby={titleId} closable={false} open={selectedId !== null} onClose={close} width="100%" zIndex={950}
        rootClassName="h5-contract-drawer" destroyOnHidden>
        {selectedId === recoveryNotice?.contractId && recoveryNotice?.content}
        <H5DetailContent loading={loading} loadingLabel="正在加载合约详情" emptyText="当前列表中未找到该合约"
          error={!details && error ? { message: "合约详情加载失败" } : null} onRetry={onReload}>
          {details && <div className="h5-detail-flow">
            {actions.length > 0 && <div className="h5-drilldown-page__header h5-drilldown-page__actions">
              <H5ActionMenu actions={actions} />
            </div>}
            <H5LedgerSummary columns={detailFields} row={details} />
            {otherFields.length > 0 && <H5Disclosure className="h5-detail-group" summary="金额与合约资料">
              <RecordFields className="h5-detail-fields" fields={otherFields} row={details} index={0} />
            </H5Disclosure>}
            {renderDetails(details)}
          </div>}
        </H5DetailContent>
      </Drawer>
    </ConfigProvider>
  </>;
}
