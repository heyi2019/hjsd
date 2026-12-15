import { Descriptions, Typography } from "antd";
import { ErrorBanner } from "@/shared/ui";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import type { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import type { OrderFormField } from "@/shared/api/types/forms";

type Props = {
  scopeLabel: string;
  values?: Record<string, unknown> | null;
  fieldDefs: OrderFormField[];
  resource: ReturnType<typeof useOrderFormConfig>;
  columns: number;
  inline: boolean;
};

export function PartyExtraFields({ scopeLabel, values, fieldDefs, resource, columns, inline }: Props) {
  return <>
    <h3 className="ui-title-spaced customer-detail__section-title">扩展字段</h3>
    <ExtraFieldValues scopeLabel={scopeLabel} values={values} fieldDefs={fieldDefs} resource={resource} columns={columns} inline={inline} />
  </>;
}

function ExtraFieldValues({ scopeLabel, values, fieldDefs, resource, columns, inline }: Props) {
  if (resource.error) return <ErrorBanner error={{ ...resource.error, message: `字段配置加载失败：${resource.error.message}` }}
    onRetry={resource.retry} retrying={resource.loading} />;
  if (!resource.ready) return <div role="status">正在加载字段配置…</div>;
  const items = buildFormExtraDisplay(values, fieldDefs);
  if (!items.length) return <Typography.Paragraph type="secondary">
    {fieldDefs.length ? "无扩展字段值" : `未配置扩展字段；在「设置 › 表单字段 › ${scopeLabel}」新增自定义字段后，建档与详情会自动带出。`}
  </Typography.Paragraph>;
  return <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered size="small">
    {items.map(item => (
      <Descriptions.Item key={item.key} label={`${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`}>
        {formatExtraDisplayValue(item.value, fieldDefs.find(field => field.field_key === item.key)?.options) || "未填写"}
      </Descriptions.Item>
    ))}
  </Descriptions>;
}
