import { HelpHint } from "@/shared/ui/HelpHint";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { TableOutlined } from "@ant-design/icons";
import { Input, Typography } from "antd";
import { ErrorBanner, Select } from "../../../../shared/ui";
import type { useListColumnsController } from "./useListColumnsController";

type Controller = ReturnType<typeof useListColumnsController>;
type AddColumnDialogProps = Pick<Controller,
  | "bindingColumn" | "addOpen" | "saving" | "setAddOpen" | "submitAdd"
  | "selectedField" | "addError" | "fieldError" | "loadFields" | "fieldsLoading"
  | "setSelectedField" | "groupedFieldOptions" | "customLabel" | "selectedOptionLabel" | "setCustomLabel"
>;

export function AddColumnDialog({
  bindingColumn, addOpen, saving, setAddOpen, submitAdd, selectedField, addError,
  fieldError, loadFields, fieldsLoading, setSelectedField, groupedFieldOptions,
  customLabel, selectedOptionLabel, setCustomLabel,
}: AddColumnDialogProps) {
  const mobile = useH5Viewport();
  const fields = useRef<HTMLDivElement>(null);
  const [awaitingFocus, setAwaitingFocus] = useState(false);
  useEffect(() => {
    if (!awaitingFocus || fieldsLoading) return;
    setAwaitingFocus(false);
    const root = fields.current;
    if (!addOpen || mobile || !root || root.closest(".ant-modal")?.firstElementChild !== document.activeElement) return;
    root.querySelector<HTMLInputElement>("input:not(:disabled):not([type=hidden])")?.focus();
  }, [addOpen, awaitingFocus, fieldsLoading, mobile]);
  return (
      <FeatureModal h5Sheet="adaptive" presentation="editor" dirty={Boolean(selectedField || customLabel)}
        wrapClassName={mobile ? undefined : "settings-overlay"}
        title={<OverlayTitle icon={<TableOutlined />}>{bindingColumn ? "指定字段来源" : "新增自定义列"}</OverlayTitle>}
        open={addOpen}
        afterOpenChange={mobile ? undefined : setAwaitingFocus}
        onCancel={() => { if (!saving) setAddOpen(false); }}
        onOk={() => void submitAdd()}
        okText={bindingColumn ? "确认来源" : "确认新增"}
        confirmLoading={saving}
        okButtonProps={{ disabled: !selectedField || saving }}
        cancelText="取消"
        destroyOnHidden
      >
        <ErrorBanner error={addError} />
        <ErrorBanner error={fieldError} onRetry={loadFields} retrying={fieldsLoading} />
        <Typography.Paragraph type="secondary">
          {bindingColumn ? "请选择列对应的表单来源；列名和显示设置保留，编码相同的选项使用新来源的名称。" : <>
          选择表单自定义字段或已有的历史字段，添加到当前列表。
          </>}
        </Typography.Paragraph>
        <div ref={fields} className="list-columns__add-fields">
          <Typography.Text strong><HelpHint label="来源字段" text="来源字段">表单中的选项字段显示对应名称，历史字段按原值展示。没有字段值的记录显示「-」。</HelpHint></Typography.Text>
          <Select
            aria-label="自定义列来源字段"
            disabled={saving || fieldsLoading || Boolean(fieldError)}
            loading={fieldsLoading}
            showSearch
            optionFilterProp="label"
            placeholder="选择字段（表单自定义 / 数据中已有值）"
            value={selectedField}
            onChange={(value) => setSelectedField(String(value))}
            options={groupedFieldOptions}
            className="ui-control-full"
            classNames={{ popup: { root: "list-column-field-pop" } }}
          />
          {!bindingColumn && <><Typography.Text strong><HelpHint label="列名" text="列名">列名留空时使用字段标签，新增后可隐藏、排序与固定。</HelpHint></Typography.Text>
          <Input
            aria-label="自定义列列名"
            disabled={saving}
            value={customLabel}
            maxLength={64}
            placeholder={selectedOptionLabel ?? "如：会员等级"}
            onChange={(event) => setCustomLabel(event.target.value)}
          />
          </>}
        </div>
      </FeatureModal>
  );
}
