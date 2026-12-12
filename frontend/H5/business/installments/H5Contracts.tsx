import { RightOutlined } from "@ant-design/icons";
import { Drawer, Pagination } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Fragment, useId, type ReactNode } from "react";
import type { ContractAction } from "@/business/installments/contractColumns";
import { useLocation, useNavigate } from "react-router-dom";
import type { Installment } from "@/shared/api/types/installments";
import { columnKey } from "@/shared/lib/listColumns";
import { money } from "@/shared/lib/format";
import { useSession } from "@/shared/state/session";
import { RecordFields, fieldsOf } from "@h5/shared/ui/H5TableRecord";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import "./H5Contracts.css";

export function H5Contracts({ rows, columns, contractActions: getContractActions, loading, error, page, pageSize, total, onPageChange, renderDetails, onReload }: {
  rows: Installment[]; columns: ColumnsType<Installment>; contractActions: (row: Installment) => ContractAction[]; loading: boolean; error: boolean;
  page: number; pageSize: number; total: number;
  onPageChange: (page: number, size: number) => void;
  renderDetails: (row: Installment) => ReactNode;
  onReload?: () => void | Promise<unknown>;
}) {
  const { can } = useSession();
  const summaryId = useId();
  const location = useLocation();
  const navigate = useNavigate();
  const selectedId = typeof location.state?.h5ContractId === "number" ? location.state.h5ContractId : null;
  const open = (id: number) => navigate(
    { pathname: location.pathname, search: location.search },
    { state: { ...location.state, h5ContractId: id } },
  );
  const close = () => navigate(-1);
  const fields = fieldsOf(columns);
  const summary = ["inst_no", "status", "party", "remaining"].flatMap(key => fields.filter(field => columnKey(field) === key));
  const details = rows.find(row => row.id === selectedId);
  const actionColumn = fields.find(field => columnKey(field) === "actions");
  const actions = details && actionColumn ? getContractActions(details).filter(action => can(action.permission)) : [];
  const contractActions = actions.filter(action => action.group === "contract");
  const riskActions = actions.filter(action => action.group === "risk");
  return <>
    <H5PullToRefresh onRefresh={onReload ?? (() => undefined)} disabled={loading || !onReload}>
      <section aria-label="分期合约列表" aria-busy={loading}>
        {!error && rows.map((row, index) => <div className="contract-h5-row" key={row.id}>
          <button className="contract-h5-row__open" type="button" disabled={loading}
            aria-label={summary.some(field => columnKey(field) === "inst_no") ? row.inst_no : "合约详情"}
            aria-describedby={summary.length ? `${summaryId}-${row.id}` : undefined} onClick={() => open(row.id)} />
          <span className="contract-h5-summary" id={`${summaryId}-${row.id}`}>
            {summary.length ? <RecordFields fields={summary} row={row} index={index} /> : "合约详情"}
          </span>
          <RightOutlined aria-hidden />
        </div>)}
        {loading && <H5ListSkeleton rows={Math.min(pageSize, 5)} />}
        {!loading && error && <div className="inventory-h5-list__notice">
          分期合约数据不可用
          {onReload && <button type="button" className="h5-list-retry" onClick={() => onReload()}>重新加载</button>}
        </div>}
        {!loading && !error && !rows.length && <div className="inventory-h5-list__notice">暂无分期合约</div>}
      </section>
    </H5PullToRefresh>
    {!error && total > 0 && <Pagination size="small" className="orders-h5-list__paging" current={page}
      pageSize={pageSize} total={total} showLessItems showSizeChanger onChange={onPageChange} />}
    <Drawer title="合约详情" closable={{ "aria-label": "返回分期与回款", closeIcon: <span>‹ 分期与回款</span> }} open={selectedId !== null} onClose={close} width="100%" zIndex={950}
      rootClassName="h5-contract-drawer" destroyOnHidden>
      {!details && <div className="h5-contract-card" role="status">
        {loading ? "正在加载合约详情" : error ? <>
          合约详情加载失败
          {onReload && <button type="button" className="h5-list-retry" onClick={() => onReload()}>重新加载</button>}
        </> : "当前列表中未找到该合约"}
      </div>}
      {details && <>
        <div className="h5-contract-card">
          <RecordFields fields={fields.filter(field => ["inst_no", "status"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
          {fields.some(field => columnKey(field) === "remaining") && <div className="h5-contract-remaining">
            <span>剩余应收</span><strong>¥{money(details.remaining_receivable)}</strong>
          </div>}
          <RecordFields fields={fields.filter(field => !["actions", "inst_no", "status", "remaining"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
        </div>
        {contractActions.length > 0 && <div className="h5-contract-card"><h3>合约操作</h3><div className="h5-contract-buttons">{contractActions.map(action => <Fragment key={action.key}>{action.button}</Fragment>)}</div></div>}
        {riskActions.length > 0 && <div className="h5-contract-card"><h3>违约与退款</h3><div className="h5-contract-buttons">{riskActions.map(action => <Fragment key={action.key}>{action.button}</Fragment>)}</div></div>}
        {renderDetails(details)}
      </>}
    </Drawer>
  </>;
}
