import { CopyableValue } from "@/shared/ui/CopyableValue";
/** 字段配置表格列：从 useOrderFormFieldsPanelController 逐字提取（无 hooks、无副作用改动）。 */
import { Button, Space, Switch, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "../../../../shared/api/types/forms";
import { FIELD_TYPE_LABEL } from "../../../../shared/lib/labels";
import { configurableLabel } from "../../../../shared/lib/optionSets";
import { ConfirmButton, PermissionButton, PermissionGate, StatusTag } from "../../../../shared/ui";
import {
  FLOW_DIRECTION_OPTIONS,
  isManagedOptionField,
  describeCondition,
} from "./OrderFormFieldsPanel.fragments";

type LabelOption = { value: string; label: string };
type ReferenceNames = { data: string[] | null; loading: boolean; error: unknown; reload: () => void | Promise<void> };

function referenceNames(label: string, resource: ReferenceNames) {
  if (resource.error) return <span>{label} · 加载失败 <Button type="link" size="small" aria-label={`重试${label}`} onClick={() => void resource.reload()}>重试</Button></span>;
  if (resource.loading || !resource.data) return `${label} · 加载中`;
  return `${label} · ${resource.data.slice(0, 2).join("、") || "暂无"}等 ${resource.data.length} 项`;
}

export function buildOrderFormFieldColumns(params: {
  orderedSectionOptions: LabelOption[];
  pendingIds: Set<number>;
  toggleRequired: (row: OrderFormField, checked: boolean) => Promise<void>;
  activeType: string;
  rows: OrderFormField[];
  conditionOptions: (field: string) => LabelOption[];
  rowsReady: boolean;
  isRowsReady: () => boolean;
  gameTypeNames: ReferenceNames;
  intermediaryPlatformNames: ReferenceNames;
  intermediaryTypeNames: ReferenceNames;
  compensationTypeNames: ReferenceNames;
  load: (code: string) => Promise<void>;
  triggerId: (key: string) => string | undefined;
  startEditing: (row: OrderFormField) => void;
}): ColumnsType<OrderFormField> {
  const {
    orderedSectionOptions, pendingIds, toggleRequired, activeType, rows, conditionOptions, rowsReady, isRowsReady,
    gameTypeNames, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames,
    load, startEditing,
  } = params;
  return [
    { title: "标签", dataIndex: "label" },
    {
      title: "字段键",
      key: "field_key",
      dataIndex: "field_key",
      render: (value: string) => <CopyableValue inline label="字段键" value={value} />,
    },
    {
      title: "归属板块",
      dataIndex: "section",
      render: (value: OrderFormField["section"]) => orderedSectionOptions.find((item) => item.value === value)?.label ?? "其他补充信息",
    },
    { title: "排序", dataIndex: "sort_order", width: 72 },
    { title: "类型", dataIndex: "field_type", render: (v: string, row) => !row.is_custom && ["business_proof_images", "proof_images", "expense_proof_images"].includes(row.field_key) ? "图片或视频" : !row.is_custom && row.field_key === "sale_customer_link" ? "关联检查" : isManagedOptionField(activeType, row.field_key) ? "联动选择" : configurableLabel("FIELD_TYPE", v, FIELD_TYPE_LABEL) },
    { title: "资金流向性质", dataIndex: "flow_direction", render: (value: OrderFormField["flow_direction"]) => FLOW_DIRECTION_OPTIONS.find((item) => item.value === value)?.label ?? "-" },
    {
      title: "必填",
      dataIndex: "required",
      render: (value: boolean, row: OrderFormField) => (
        <Space direction="vertical" size={4}>
          <PermissionGate
            permission="field-definition.manage"
            fallback={<Typography.Text type="secondary">{value ? "必填" : row.required_when ? "条件必填" : "选填"}</Typography.Text>}
          >
            <Switch
              checked={value}
              disabled={!rowsReady || Boolean(row.required_locked) || pendingIds.has(row.id)}
              loading={pendingIds.has(row.id)}
              aria-label={`必填_${row.field_key}`}
              onChange={(checked: boolean) => { if (isRowsReady()) void toggleRequired(row, checked); }}
            />
          </PermissionGate>
          {row.required_when ? (
            <Typography.Text type="secondary" aria-label={`条件_${row.field_key}`}>
              {row.required_when.hide_when_unmet ? "满足时显示并必填：" : row.required_when.readonly_when_unmet ? "满足时可编辑并必填：" : "条件必填："}{describeCondition(
                rows.find((item) => item.field_key === row.required_when?.field)?.label ?? row.required_when.field,
                row.required_when,
                conditionOptions(row.required_when.field),
              )}
              {row.required_when.second && <>
                {row.required_when.join === "any" ? " 或 " : " 且 "}
                {describeCondition(
                  rows.find((item) => item.field_key === row.required_when?.second?.field)?.label ?? row.required_when.second.field,
                  row.required_when.second, conditionOptions(row.required_when.second.field),
                )}
              </>}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: "选项",
      dataIndex: "options",
      render: (value: Array<{ value: string; label: string }> | null | undefined, row) =>
        ["HS", "DG"].includes(activeType) && row.field_key === "customer_id" ? "客户档案 · 按编号或名称搜索" :
        activeType === "LEAD" && row.field_key === "request_type" ? "客户建档 · 需求类型" :
        row.field_key === "game_type" ? referenceNames("游戏类型主数据", gameTypeNames) :
        row.field_key === "channel_region" ? "游戏类型渠道／区服主数据 · 随游戏类型联动" :
        row.field_key === "intermediary_platform" ? referenceNames("经手平台主数据", intermediaryPlatformNames) :
        row.field_key === "intermediary_type" ? referenceNames("中介类型主数据", intermediaryTypeNames) :
        row.field_key === "compensation_type" ? referenceNames("包赔类型主数据", compensationTypeNames) :
        row.field_key === "payment_pool_id" || (["INSTPAY", "INSTSETTLE"].includes(activeType) && row.field_key === "pool_id") || (["INSTCANCEL", "INVCANCEL"].includes(activeType) && row.field_key === "refund_pool_id") ? "资金账户主数据 · 随资金账户配置联动" :
        ["customer_source", "dg_customer_source"].includes(row.field_key) ? "客户来源主数据 · 回收/代挂共用" :
        value && value.length
          ? value.map((o) => o.label).join("、")
          : "-",
    },
    {
      title: "启用",
      dataIndex: "is_active",
      render: (value: boolean) => (
        <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "是" : "否"} />
      ),
    },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <PermissionGate permission="field-definition.manage">
          <Space size={2}>
            <PermissionButton
              permission="field-definition.manage"
              size="small"
              id={params.triggerId(`edit-${row.id}`)} aria-label={`编辑${row.label}`}
              disabled={!rowsReady || pendingIds.has(row.id)}
              onClick={() => startEditing(row)}
            >
              编辑
            </PermissionButton>
            <ConfirmButton
              permission="field-definition.manage"
              size="small"
              disabled={!rowsReady || Boolean(row.required_locked) || pendingIds.has(row.id)}
              title={row.is_active ? `停用字段「${row.label}」` : `启用字段「${row.label}」`}
              description={row.is_active
                ? "停用后该字段从建单表单消失（自定义字段值保留在订单数据中）。若被其它字段的条件必填引用，需先解除条件。"
                : "启用后该字段重新出现在建单表单中。"}
              danger={row.is_active}
              onConfirm={async () => {
                if (!isRowsReady()) return;
                await orderFormFieldsApi.setActive(row.id, !row.is_active, row.revision);
                await load(activeType);
              }}
            >
              {row.is_active ? "停用" : "启用"}
            </ConfirmButton>
              <Tooltip title={!row.is_custom ? "预置字段不可删除（仅自定义字段可删）" : undefined}>
                <span>
                  <ConfirmButton
                    permission="field-definition.manage"
                    size="small"
                    danger
                    disabled={!rowsReady || !row.is_custom || pendingIds.has(row.id)}
                    title={`删除字段「${row.label}」`}
                    description="删除后不可恢复；自定义字段的历史值仍保留在订单数据中。"
                    okText="确认删除"
                    onConfirm={async () => {
                      if (!isRowsReady()) return;
                      await orderFormFieldsApi.remove(row.id, row.revision);
                      appMessage.success("字段已删除");
                      await load(activeType);
                    }}
                  >
                    删除
                  </ConfirmButton>
                </span>
              </Tooltip>
          </Space>
        </PermissionGate>
      ),
    },
  ];

}
