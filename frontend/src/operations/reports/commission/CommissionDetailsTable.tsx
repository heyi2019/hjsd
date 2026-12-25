import { ALLOCATION_TYPE_LABEL } from "../../../business/profit_allocation/allocationHelpers";
import type { ColumnsType } from "antd/es/table";
import type { CommissionOrderGroup, CommissionRow } from "../../../shared/api/types/reporting";
import { useListViewColumns } from "../../../shared/lib/listColumns";
import { DataTable, MoneyText } from "../../../shared/ui";
import "./CommissionReport.css";

export const commissionDetailFields = ["user_name", "profit_base", "rate"] as const;

export function CommissionDetailsTable({ row, personName, showRole = false, className = "ui-table-wrap commission-detail-container" }: {
  row: CommissionOrderGroup;
  personName?: (detail: CommissionRow) => string;
  className?: string;
  showRole?: boolean;
}) {
  const name = personName ?? ((detail: CommissionRow) => detail.user_id == null ? "公司" : detail.user_name || `人员${detail.user_id}`);
  const { arrange } = useListViewColumns("RPT_COMMISSION");
  const columns: ColumnsType<CommissionRow & { detail_key: string }> = [
    { title: "分润人员", key: "user_name", width: 180, render: (_value, detail) => {
      const role = detail.allocation_type;
      if (!showRole || !role || role === "COMPANY" || !ALLOCATION_TYPE_LABEL[role]) return name(detail);
      return <span className="commission-recipient">
        <span className="commission-role">{ALLOCATION_TYPE_LABEL[role]}</span>
        <span>{name(detail)}</span>
      </span>;
    } },
    { title: "分润金额", dataIndex: "profit_base", width: 140, align: "right", render: (value: string | null) => {
      if (row.allocation_unconfigured) return "未配置";
      if (row.needs_adjustment) return "待调整";
      return value == null ? "-" : <MoneyText value={value} />;
    } },
    { title: "分润比例", dataIndex: "rate", width: 120, align: "right", render: (value: string) => row.needs_adjustment || row.allocation_unconfigured ? "—" : `${value}%` },
  ];
  return (
    <div className={className}>
      <div className="commission-detail-table">
        <DataTable<CommissionRow & { detail_key: string }>
          desktopDetail
          h5Summary={commissionDetailFields}
          ariaLabel="分润明细"
          columns={arrange(columns)}
          rows={row.orders.map((detail, index) => ({ ...detail, detail_key: `${row.order_id}-${index}` }))}
          rowKey="detail_key"
          pagination={false}
          size="small"
          scroll={{ x: "max-content" }}
        />
      </div>
    </div>
  );
}
