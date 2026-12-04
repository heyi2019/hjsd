import { RightOutlined } from "@ant-design/icons";
import { Drawer, Pagination, Spin } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useState, type ReactNode } from "react";
import type { Installment } from "@/shared/api/types/installments";
import { columnKey } from "@/shared/lib/listColumns";
import { RecordFields, fieldsOf } from "@h5/shared/ui/MobileTableRecord";

export function MobileContracts({ rows, columns, loading, error, page, pageSize, total, onPageChange, renderDetails }: {
  rows: Installment[]; columns: ColumnsType<Installment>; loading: boolean; error: boolean;
  page: number; pageSize: number; total: number;
  onPageChange: (page: number, size: number) => void;
  renderDetails: (row: Installment) => ReactNode;
}) {
  const [selectedId, select] = useState<number | null>(null);
  const fields = fieldsOf(columns);
  const summary = ["inst_no", "status", "party", "remaining"].flatMap(key => fields.filter(field => columnKey(field) === key));
  const details = rows.find(row => row.id === selectedId);
  return <>
    <section aria-label="分期合约列表" aria-busy={loading}>
      {!error && rows.map((row, index) => <button className="contract-mobile-row" type="button" key={row.id}
        disabled={loading} aria-label={summary.some(field => columnKey(field) === "inst_no") ? row.inst_no : "合约详情"}
        onClick={() => select(row.id)}>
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
    <Drawer title="合约详情" open={Boolean(details)} onClose={() => select(null)} width="100%" zIndex={950}
      rootClassName="mobile-contract-drawer" destroyOnHidden>
      {details && <>
        <div className="mobile-contract-card"><RecordFields fields={fields.filter(field => columnKey(field) !== "actions")} row={details} index={rows.indexOf(details)} /></div>
        {fields.some(field => columnKey(field) === "actions") && <div className="mobile-contract-card"><RecordFields fields={fields.filter(field => columnKey(field) === "actions")} row={details} index={rows.indexOf(details)} /></div>}
        {renderDetails(details)}
      </>}
    </Drawer>
  </>;
}
