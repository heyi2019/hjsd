import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { EditOutlined } from "@ant-design/icons";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { InlineError, Select } from "@/shared/ui";
import { useState } from "react";
import { Alert, Input } from "antd";
import type { EditKey, ImportRow } from "../../shared/api/orderImport.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export type ApplyOrderEdit = (index: EditKey, patch: Record<string, string>) => Promise<string | undefined>;

interface Props {
  index: EditKey;
  row: Pick<ImportRow, "row" | "errors">;
  values: Record<string, string>;
  choices: Record<string, string[]>;
  disabled: boolean;
  onApply: ApplyOrderEdit;
}

export function OrderImportRowEditor({ index, row, values, choices, disabled, onApply }: Props) {
  const compact = !useH5Viewport() && Object.keys(values).length <= 1;
  const label = typeof index === "number" ? "订单"
    : index.startsWith("cashflows:") ? "资金明细"
    : index.startsWith("rebates:") ? "返点明细"
    : index.startsWith("events:") ? "操作明细" : "详情";
  const [patch, setPatch] = useState<Record<string, string> | null>(null);
  const session = useRequestSession(patch ? index : null);
  const action = useAsyncAction();
  const update = (field: string, value: string) => setPatch((prev) => ({ ...prev, [field]: value }));
  const save = () => action.run(async () => {
    if (!patch || disabled) return;
    const token = session.start();
    const message = await onApply(index, patch);
    if (!session.isCurrent(token)) return;
    if (message) throw new Error(message);
    setPatch(null);
  });

  return <>
    <PermissionButton permission="order.import.edit" type="link" size="small" disabled={disabled} onClick={() => { action.clearError(); setPatch({}); }}>{label === "订单" ? "编辑" : `编辑${label}`}</PermissionButton>
    {patch && <FeatureModal h5Sheet="adaptive" presentation="editor" dirty={Object.keys(patch).length > 0} open rootClassName="settings-compact-dialog" title={<OverlayTitle icon={<EditOutlined />}>{`编辑${label} · 第 ${row.row} 行`}</OverlayTitle>} centered={compact} width={compact ? 460 : 720}
      onCancel={() => { if (!action.isPending()) setPatch(null); }} okText="保存并重新预检" cancelText="取消"
      confirmLoading={action.pending} cancelButtonProps={{ disabled: action.pending }}
      closable={!action.pending} maskClosable={!action.pending} keyboard={!action.pending}
      okButtonProps={{ disabled: disabled || !Object.keys(patch).length }}
      onOk={save}>
      <InlineError error={action.error} />
      {row.errors.length > 0 && <Alert type="warning" message={row.errors.join("、")} />}
      <div className="order-import-edit">
        {Object.entries(values).map(([field, original]) => {
          const value = patch[field] ?? original;
          return <div key={field}>
            <div>{field}</div>
            {choices[field] ? <Select aria-label={field} disabled={action.pending} showSearch allowClear value={value || undefined}
              options={choices[field].map((item) => ({ value: item, label: item }))}
              onChange={(next) => update(field, next ?? "")} />
              : ["订单备注", "账号描述", "备注", "原因"].includes(field)
                ? <Input.TextArea aria-label={field} disabled={action.pending} autoSize={{ minRows: 2, maxRows: 5 }} value={value}
                    onChange={(event) => update(field, event.target.value)} />
                : <Input aria-label={field} disabled={action.pending} value={value} onChange={(event) => update(field, event.target.value)}
                  placeholder={["动作时间", "时间", "收到日期"].includes(field) ? "YYYY-MM-DD" : field.endsWith("时间") ? "YYYY-MM-DD 或 YYYY-MM-DD HH:mm" : undefined} />}
          </div>;
        })}
      </div>
      修改仅用于本次导入，原文件保持不变。
    </FeatureModal>}
  </>;
}
