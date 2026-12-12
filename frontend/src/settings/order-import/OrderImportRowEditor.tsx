import { PermissionButton } from "@/shared/ui/PermissionButton";
import { Select } from "@/shared/ui";
import { useState } from "react";
import { Alert, Input, Modal } from "antd";
import type { ImportRow } from "../../shared/api/orderImport.api";

interface Props {
  index: number;
  row: ImportRow;
  values: Record<string, string>;
  choices: Record<string, string[]>;
  disabled: boolean;
  onApply: (index: number, patch: Record<string, string>) => void;
}

export function OrderImportRowEditor({ index, row, values, choices, disabled, onApply }: Props) {
  const [patch, setPatch] = useState<Record<string, string> | null>(null);
  const update = (field: string, value: string) => setPatch((prev) => ({ ...prev, [field]: value }));

  return <>
    <PermissionButton permission="order.create" type="link" size="small" disabled={disabled} onClick={() => setPatch({})}>编辑</PermissionButton>
    {patch && <Modal open title={`编辑订单 · 第 ${row.row} 行`} width={680}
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
              : <Input aria-label={field} value={value} onChange={(event) => update(field, event.target.value)}
                  placeholder={field.endsWith("时间") ? "YYYY-MM-DD HH:mm" : undefined} />}
          </div>;
        })}
      </div>
      修改仅用于本次导入，原文件保持不变。
    </Modal>}
  </>;
}
