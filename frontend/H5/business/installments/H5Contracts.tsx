import { RightOutlined } from "@ant-design/icons";
import { Drawer } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Fragment, useId, type ReactNode } from "react";
import type { ContractAction } from "@/business/installments/ContractRowActions";
import { useLocation, useNavigate } from "react-router-dom";
import type { Installment } from "@/shared/api/types/installments";
import { columnKey } from "@/shared/lib/listColumns";
import { MoneyText } from "@/shared/ui/MoneyText";
import { useSession } from "@/shared/state/session";
import { RecordFields, fieldsOf, summaryFields } from "@h5/shared/ui/H5TableRecord";
import { H5DrawerHeader } from "@h5/shared/ui/H5Navigation";
import { H5DetailContent } from "@h5/shared/ui/H5DetailPage";
import { H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import "./H5Contracts.css";

export function H5Contracts({ rows, columns, contractActions: getContractActions, error, renderDetails, ...list }: H5CardListProps<Installment> & {
  columns: ColumnsType<Installment>; contractActions: (row: Installment) => ContractAction[]; error: boolean;
  renderDetails: (row: Installment) => ReactNode;
}) {
  const { loading, onReload } = list;
  const { can } = useSession();
  const summaryId = useId();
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
  const details = rows.find(row => row.id === selectedId);
  const actionColumn = fields.find(field => columnKey(field) === "actions");
  const actions = details && actionColumn ? getContractActions(details).filter(action => can(action.permission)) : [];
  const contractActions = actions.filter(action => action.group === "contract");
  const riskActions = actions.filter(action => action.group === "risk");
  return <>
    <H5CardList {...list} rows={rows} label="分期合约列表" emptyText="暂无分期合约"
      errorText={error ? "分期合约数据不可用" : undefined}>
      {(row, index) => <div className="contract-h5-row" key={row.id}>
        <button className="contract-h5-row__open" type="button" disabled={loading}
          aria-label={summary.some(field => columnKey(field) === "inst_no") ? row.inst_no : "合约详情"}
          aria-describedby={summary.length ? `${summaryId}-${row.id}` : undefined} onClick={() => open(row.id)} />
        <span className="contract-h5-summary" id={`${summaryId}-${row.id}`}>
          {summary.length ? <RecordFields fields={summary} row={row} index={index} /> : "合约详情"}
        </span>
        <RightOutlined aria-hidden />
      </div>}
    </H5CardList>
    <Drawer title={<H5DrawerHeader title="合约详情" titleId={titleId} parentLabel="分期与回款" onBack={close} />}
      aria-labelledby={titleId} closable={false} open={selectedId !== null} onClose={close} width="100%" zIndex={950}
      rootClassName="h5-contract-drawer" destroyOnHidden>
      <H5DetailContent loading={loading} loadingLabel="正在加载合约详情" emptyText="当前列表中未找到该合约"
        error={!details && error ? { message: "合约详情加载失败" } : null} onRetry={onReload}>
        {details && <>
          <div className="h5-contract-card">
            <RecordFields fields={fields.filter(field => ["inst_no", "status"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
            {fields.some(field => columnKey(field) === "remaining") && <div className="h5-contract-remaining">
              <span>剩余应收</span><strong><MoneyText value={details.remaining_receivable} yuan emptyText="—" /></strong>
            </div>}
            <RecordFields fields={fields.filter(field => !["actions", "inst_no", "status", "remaining"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
          </div>
          {contractActions.length > 0 && <div className="h5-contract-card"><h3>合约操作</h3><div className="h5-contract-buttons">{contractActions.map(action => <Fragment key={action.key}>{action.button}</Fragment>)}</div></div>}
          {riskActions.length > 0 && <div className="h5-contract-card"><h3>违约与退款</h3><div className="h5-contract-buttons">{riskActions.map(action => <Fragment key={action.key}>{action.button}</Fragment>)}</div></div>}
          {renderDetails(details)}
        </>}
      </H5DetailContent>
    </Drawer>
  </>;
}
