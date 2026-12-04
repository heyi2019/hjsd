import { RightOutlined } from "@ant-design/icons";
import { Drawer, Pagination, Spin } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Children, isValidElement, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Installment } from "@/shared/api/types/installments";
import { columnKey } from "@/shared/lib/listColumns";
import { money } from "@/shared/lib/format";
import { useSession } from "@/shared/state/session";
import { RecordFields, fieldsOf } from "@h5/shared/ui/MobileTableRecord";

export function MobileContracts({ rows, columns, loading, error, page, pageSize, total, onPageChange, renderDetails }: {
  rows: Installment[]; columns: ColumnsType<Installment>; loading: boolean; error: boolean;
  page: number; pageSize: number; total: number;
  onPageChange: (page: number, size: number) => void;
  renderDetails: (row: Installment) => ReactNode;
}) {
  const { can } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const selectedId = typeof location.state?.mobileContractId === "number" ? location.state.mobileContractId : null;
  const open = (id: number) => navigate(
    { pathname: location.pathname, search: location.search },
    { state: { ...location.state, mobileContractId: id } },
  );
  const close = () => navigate(-1);
  const fields = fieldsOf(columns);
  const summary = ["inst_no", "status", "party", "remaining"].flatMap(key => fields.filter(field => columnKey(field) === key));
  const details = rows.find(row => row.id === selectedId);
  const actionColumn = fields.find(field => columnKey(field) === "actions");
  const actions = details && actionColumn?.render?.(undefined, details, rows.indexOf(details));
  const buttons = isValidElement<{ children?: ReactNode }>(actions) ? Children.toArray(actions.props.children) : [];
  const permitted = (button: ReactNode) => !isValidElement<{ permission?: string }>(button)
    || !button.props.permission || can(button.props.permission);
  const contractActions = buttons.filter((button, index) => [0, 1, 2, 4].includes(index) && permitted(button));
  const riskActions = buttons.filter((button, index) => [3, 5].includes(index) && permitted(button));
  return <>
    <section aria-label="分期合约列表" aria-busy={loading}>
      {!error && rows.map((row, index) => <button className="contract-mobile-row" type="button" key={row.id}
        disabled={loading} aria-label={summary.some(field => columnKey(field) === "inst_no") ? row.inst_no : "合约详情"}
        onClick={() => open(row.id)}>
        <span className="contract-mobile-summary">
          {summary.length ? <RecordFields fields={summary} row={row} index={index} /> : "合约详情"}
        </span>
        <RightOutlined aria-hidden />
      </button>)}
      {loading && <Spin size="small" aria-label="加载合约" />}
      {!loading && (error || !rows.length) && <div className="inventory-mobile-list__notice">{error ? "分期合约数据不可用，请点击重新加载" : "暂无分期合约"}</div>}
    </section>
    {!error && total > 0 && <Pagination size="small" className="orders-mobile-list__paging" current={page}
      pageSize={pageSize} total={total} showLessItems showSizeChanger onChange={onPageChange} />}
    <Drawer title="合约详情" closable={{ "aria-label": "返回分期与回款", closeIcon: <span>‹ 分期与回款</span> }} open={Boolean(details)} onClose={close} width="100%" zIndex={950}
      rootClassName="mobile-contract-drawer" destroyOnHidden>
      {details && <>
        <div className="mobile-contract-card">
          <RecordFields fields={fields.filter(field => ["inst_no", "status"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
          {fields.some(field => columnKey(field) === "remaining") && <div className="mobile-contract-remaining">
            <span>剩余应收</span><strong>¥{money(details.remaining_receivable)}</strong>
          </div>}
          <RecordFields fields={fields.filter(field => !["actions", "inst_no", "status", "remaining"].includes(columnKey(field)))} row={details} index={rows.indexOf(details)} />
        </div>
        {contractActions.length > 0 && <div className="mobile-contract-card"><h3>合约操作</h3><div className="mobile-contract-buttons">{contractActions}</div></div>}
        {riskActions.length > 0 && <div className="mobile-contract-card"><h3>违约与退款</h3><div className="mobile-contract-buttons">{riskActions}</div></div>}
        {renderDetails(details)}
      </>}
    </Drawer>
  </>;
}
