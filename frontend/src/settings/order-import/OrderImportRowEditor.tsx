import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { EditOutlined } from "@ant-design/icons";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { Select } from "@/shared/ui";
import { useState } from "react";
import { Alert, Input, Modal } from "antd";
import type { EditKey, ImportRow } from "../../shared/api/orderImport.api";

interface Props {
  index: EditKey;
  row: Pick<ImportRow, "row" | "errors">;
  values: Record<string, string>;
  choices: Record<string, string[]>;
  disabled: boolean;
  onApply: (index: EditKey, patch: Record<string, string>) => void;
}

export function OrderImportRowEditor({ index, row, values, choices, disabled, onApply }: Props) {
  const label = typeof index === "number" ? "订单"
    : index.startsWith("cashflows:") ? "资金明细"
    : index.startsWith("rebates:") ? "返点明细"
    : index.startsWith("events:") ? "操作明细" : "详情";
  const [patch, setPatch] = useState<Record<string, string> | null>(null);
  const update = (field: string, value: string) => setPatch((prev) => ({ ...prev, [field]: value }));

  return <>
    <PermissionButton permission="order.create" type="link" size="small" disabled={disabled} onClick={() => setPatch({})}>{label === "订单" ? "编辑" : `编辑${label}`}</PermissionButton>
    {patch && <Modal open title={<OverlayTitle icon={<EditOutlined />}>{`编辑${label} · 第 ${row.row} 行`}</OverlayTitle>} width={680}
      onCancel={() => setPatch(null)} okText="保存并重新预检" cancelText="取消"
      okButtonProps={{ disabled: disabled || !Object.keys(patch).length }}
      onOk={() => { onApply(index, patch); setPatch(null); }}>
      {row.errors.length > 0 && <Alert type="warning" message={row.errors.join("、")} />}
      <div className="order-import-edit">
        {Object.entries(values).map(([field, original]) => {
          const value = patch[field] ?? original;
          return <div key={field}>
            <div>{field}</div>
            {choices[field] ? <Select aria-label={field} showSearch allowClear value={value || undefined}
              options={choices[field].map((item) => ({ value: item, label: item }))}
              onChange={(next) => update(field, next ?? "")} />
              : ["订单备注", "账号描述", "备注", "原因"].includes(field)
                ? <Input.TextArea aria-label={field} autoSize={{ minRows: 2, maxRows: 5 }} value={value}
                    onChange={(event) => update(field, event.target.value)} />
                : <Input aria-label={field} value={value} onChange={(event) => update(field, event.target.value)}
                  placeholder={["动作时间", "时间", "收到日期"].includes(field) ? "YYYY-MM-DD" : field.endsWith("时间") ? "YYYY-MM-DD HH:mm" : undefined} />}
          </div>;
        })}
      </div>
      修改仅用于本次导入，原文件保持不变。
    </Modal>}
  </>;
}
