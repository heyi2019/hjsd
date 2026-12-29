import { DetailLoading } from "@/shared/ui/PageLoading";
import { Descriptions, Typography } from "antd";
import { AppstoreOutlined } from "@ant-design/icons";
import { ErrorBanner, StatusTag } from "@/shared/ui";
import { usePartyExtraDisplay } from "./usePartyExtraDisplay";
import type { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import type { OrderFormField } from "@/shared/api/types/forms";

type Props = {
  scopeLabel: string;
  values?: Record<string, unknown> | null;
  fieldDefs: OrderFormField[];
  resource: ReturnType<typeof useOrderFormConfig>;
  columns: number;
  inline: boolean;
  showIcon?: boolean;
};

export function PartyExtraFields(props: Props) {
  const { values, fieldDefs, resource, inline } = props;
  const extraDisplay = usePartyExtraDisplay(fieldDefs);
  const items = extraDisplay(values);
  if (inline && resource.ready && !items.length && !fieldDefs.length) return null;
  return <>
    <h3 className="ui-title-spaced customer-detail__section-title">{(props.showIcon || (inline && props.columns === 2)) && <AppstoreOutlined aria-hidden />}扩展字段</h3>
    <ExtraFieldValues {...props} items={items} />
  </>;
}

function ExtraFieldValues({ scopeLabel, fieldDefs, resource, columns, inline, items }: Props & {
  items: ReturnType<ReturnType<typeof usePartyExtraDisplay>>;
}) {
  if (resource.error) return <ErrorBanner error={{ ...resource.error, message: `字段配置加载失败：${resource.error.message}` }}
    onRetry={resource.retry} retrying={resource.loading} />;
  if (!resource.ready) return <DetailLoading compact message="正在加载字段配置…" />;
  if (!items.length) return <Typography.Paragraph type="secondary">
    {fieldDefs.length ? "无扩展字段值" : `未配置扩展字段；在「设置 › 表单字段 › ${scopeLabel}」新增自定义字段后，建档与详情会自动带出。`}
  </Typography.Paragraph>;
  const paired = inline && columns === 2;
  return <Descriptions className={paired ? "h5-customer-detail__basic" : undefined}
    column={columns} bordered={!paired} colon={false} size="small">
    {items.map(item => (
      <Descriptions.Item key={item.key} label={`${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`}>
        {paired && item.key === "credit_level" && item.text === "黑名单"
          ? <StatusTag status={item.text} label={item.text} color="red" />
          : item.text || "未填写"}
      </Descriptions.Item>
    ))}
  </Descriptions>;
}
