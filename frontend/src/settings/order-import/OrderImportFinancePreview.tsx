import { Typography } from "antd";
import type { EditableFinance, EditKey, ImportPreview } from "../../shared/api/orderImport.api";
import { DataTable } from "../../shared/ui";
import { OrderImportRowEditor } from "./OrderImportRowEditor";

interface Props {
  preview: ImportPreview;
  disabled: boolean;
  onApply: (key: EditKey, patch: Record<string, string>) => void;
}

export function OrderImportFinancePreview({ preview, disabled, onApply }: Props) {
  return <>{(["cashflows", "rebates"] as const).map((section) => {
    const rebate = section === "rebates";
    const rows = rebate ? preview.editable_rebates : preview.editable_cashflows;
    if (!rows?.length) return null;
    return <section key={section}>
      <Typography.Title level={4}>{rebate ? "有效返点" : "手工流水"}</Typography.Title>
      <DataTable<EditableFinance> size="small" rowKey="edit_index" rows={rows}
        page={1} pageSize={20} total={rows.length} onPageChange={() => undefined}
        h5Summary={["number", "kind", "amount", "edit"]} scroll={{ x: 920 }} columns={[
          { title: "订单号", dataIndex: "order_no" },
          { title: rebate ? "返点单号" : "流水号", dataIndex: "number" },
          { title: rebate ? "返点类型" : "方向", dataIndex: "kind" },
          { title: "金额", dataIndex: "amount" },
          { title: "资金账户编码", dataIndex: "pool_code" },
          { title: rebate ? "收到日期" : "发生日期", key: "date", render: (_, row) => row.values[rebate ? "收到日期" : "时间"] || "—" },
          { title: "备注", key: "note", render: (_, row) => row.values["备注"] || "—" },
          { title: "操作", key: "edit", render: (_, row) => <OrderImportRowEditor
            index={`${section}:${row.edit_index}`} values={row.values} choices={preview.choices ?? {}}
            row={{ row: row.row, errors: preview.detail_errors.filter((item) =>
              item.sheet === row.sheet && item.row === row.row).map((item) => item.message) }}
            disabled={disabled} onApply={onApply} /> },
        ]} />
    </section>;
  })}</>;
}
