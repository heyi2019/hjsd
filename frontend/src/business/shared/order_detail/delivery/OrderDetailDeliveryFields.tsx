import { DesktopOrderDetailContext } from "../DesktopOrderDetail";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { createOptionLabelFilter } from "@/business/shared/forms/createOptionLabelFilter";
import { OrderDetailDescriptions } from "../OrderDetailDescriptions";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
import { indexEmployeeNames, operatorNamesById } from "@/shared/lib/operatorDisplay";
import { Descriptions, Input } from "antd";
import { useContext, useMemo, type ReactNode } from "react";
import type { AccountExecutionEvent, AccountExecutionOrder } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import type { EmployeeOption } from "@/shared/api/types/org";
import { currentDevUser } from "@/shared/api/client";
import { Select } from "@/shared/ui";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { fieldLabel, isFieldActive } from "@/shared/forms/configurable-field/rules";
import { useOrderFormConfig, FieldConfigStatus } from "@/shared/forms/configurable-field/context";
import { hasOptionBehavior, useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import type { OrderDraft } from "../editing/editor-types";
import { useOrderOperatorOptions } from "../useOrderOperatorOptions";
import { OrderDetailCustomFieldInput } from "../OrderDetailCustomFieldInput";
import type { OrderEventDraft } from "../OrderDetail.shared";

/** 交付主字段与建单表单对齐，买号和卖号分别保存。 */
const DELIVERY_FIELDS = [
  { key: "bound_phone", fallback: "换绑手机号" },
  { key: "bound_phone_owner", fallback: "手机号绑定人" },
  { key: "intermediary_platform", fallback: "交易平台" },
  { key: "intermediary_platform_other", fallback: "其他平台" },
  { key: "intermediary_type", fallback: "中介类型" },
  { key: "compensation_type", fallback: "包赔类型" },
  { key: "delivery_responsible_ids", fallback: "交付操作人" },
] as const;
function textValue(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : "-";
}

function selectOptions(options: Array<{ value: string; label: string }>, value: unknown) {
  const current = typeof value === "string" ? value : "";
  return current && !options.some((option) => option.value === current)
    ? [{ value: current, label: current }, ...options]
    : options;
}

/** 单个交付子块（买号交付 / 卖号交付）：按对应订单类型配置驱动渲染主交付字段 + DELIVER 自定义字段。
 * 两个交付方向都保留字段表格，便于详情查看、编辑和补录。 */
export function DeliverySubSection({
  title,
  orderType,
  order,
  account,
  employees,
  editing = false,
  draft,
  onExtraChange,
  onProfileChange,
  operatorUsername = currentDevUser(),
  direction,
  hasSale,
  saleEvent,
  saleEventDraft,
  onSaleEventExtraChange,
}: {
  title: string;
  orderType?: string | null | undefined;
  order?: AccountExecutionOrder;
  account?: Account | null;
  employees?: EmployeeOption[];
  editing?: boolean;
  draft?: OrderDraft;
  onExtraChange?: (key: string, value: unknown) => void;
  onProfileChange?: (changes: Partial<Account>) => void;
  operatorUsername?: string;
  direction: "BUY" | "SELL";
  hasSale: boolean;
  saleEvent?: AccountExecutionEvent;
  saleEventDraft?: OrderEventDraft;
  onSaleEventExtraChange?: (key: string, value: unknown) => void;
}) {
  const expanded = useContext(DesktopOrderDetailContext);
  const mobile = useH5Viewport();
  const { config, ready, error, retry } = useOrderFormConfig(orderType ?? undefined);
  const platformOptions = useOptionSetWithHistory("INTERMEDIARY_PLATFORM");
  const intermediaryTypeOptions = useOptionSetWithHistory("INTERMEDIARY_TYPE");
  const compensationTypeOptions = useOptionSetWithHistory("COMPENSATION_TYPE");
  const optionsByField: Record<string, Array<{ value: string; label: string }>> = {
    intermediary_platform: platformOptions ?? config.intermediary_platform?.options ?? [],
    intermediary_type: intermediaryTypeOptions ?? config.intermediary_type?.options ?? [],
    compensation_type: compensationTypeOptions ?? config.compensation_type?.options ?? [],
  };
  const extraValues = order?.extra_values;
  const allValues = { ...(extraValues ?? {}), ...(draft?.form_extra ?? {}) };
  const editableValues = direction === "SELL"
    ? Object.fromEntries(Object.entries(allValues).filter(([key]) => key.startsWith("sell_")).map(([key, value]) => [key.slice(5), value]))
    : allValues;
  const customValues = direction === "SELL"
    ? { ...(saleEvent?.form_extra ?? {}), ...(saleEventDraft?.form_extra ?? {}) }
    : editableValues;
  const { employeeOptions, defaultOperatorIds } = useOrderOperatorOptions(editing ? employees : undefined, operatorUsername);
  const filterEmployee = useMemo(createOptionLabelFilter, [employeeOptions]);
  const employeeNames = useMemo(
    () => indexEmployeeNames(employees ?? []),
    [employees],
  );
  const mainFields = useMemo(() => DELIVERY_FIELDS.map(({ key, fallback }) => {
    let value: ReactNode = "-";
    const values = editableValues;
    if (key === "bound_phone") {
      const hasStoredValue = Object.prototype.hasOwnProperty.call(values, key);
      value = hasStoredValue ? textValue(values[key])
        : direction === "BUY" && !hasSale ? account?.bound_phone || "-" : "-";
    } else if (key === "bound_phone_owner") {
      const hasOrderDraftValue = Object.prototype.hasOwnProperty.call(values, key);
      value = hasOrderDraftValue
        ? (values[key] == null ? "" : String(values[key]))
        : direction === "BUY" && !hasSale ? account?.bound_phone_owner || "-" : "-";
    } else {
      const raw = values[key];
      if (raw == null || raw === "") {
        value = "-";
      } else if (key === "delivery_responsible_ids" && Array.isArray(raw) && employees?.length) {
        value = operatorNamesById(raw, employeeNames, () => "未知操作人") || "-";
      } else if (key === "delivery_responsible_ids" && Array.isArray(raw)) {
        value = raw.length ? "操作人信息加载中" : "-";
      } else {
        const snapshotKey = direction === "SELL" ? `sell_${key}` : key;
        const snapshot = order?.option_label_snapshot?.[snapshotKey];
        value = typeof snapshot === "string" && (!editing || order?.extra_values?.[snapshotKey] === raw)
          ? snapshot : formatExtraDisplayValue(raw, optionsByField[key]);
      }
    }
    return { key, fallback, value };
  }), [account, direction, editableValues, employees, employeeNames, hasSale, platformOptions, intermediaryTypeOptions, compensationTypeOptions, config, order, editing]);
  const deliveryItems = useMemo(() => {
    const existing = buildFormExtraDisplay(customValues, Object.values(config)).filter(
      (item) => item.key !== "intermediary_platform_other" && config[item.key]?.is_custom && config[item.key]?.section === "DELIVER",
    );
    const existingKeys = new Set(existing.map((item) => item.key));
    const configured = Object.values(config)
      .filter((field) => field.field_key !== "intermediary_platform_other" && field.is_custom && field.is_active && field.section === "DELIVER" && !existingKeys.has(field.field_key))
      .map((field) => ({ key: field.field_key, label: field.label, value: "", status: "active" as const }));
    return [...existing, ...configured];
  }, [config, customValues]);
  const ownerKey = direction === "SELL" ? "sell_bound_phone_owner" : "bound_phone_owner";
  const originalOwner = Object.prototype.hasOwnProperty.call(extraValues ?? {}, ownerKey)
    ? extraValues?.[ownerKey] : direction === "BUY" && !hasSale ? account?.bound_phone_owner : undefined;
  const canFillOwner = editing && (originalOwner == null || originalOwner === "" || originalOwner === "-");
  const requiresCompensation = hasOptionBehavior(intermediaryTypeOptions, editableValues.intermediary_type, "COMPENSATION");
  const visibleFields = mainFields
    .filter((field) => isFieldActive(config, field.key) || (canFillOwner && field.key === "bound_phone_owner")
      || (requiresCompensation && field.key === "compensation_type"))
    .filter((field) => field.key !== "intermediary_platform_other" || hasOptionBehavior(platformOptions, editableValues.intermediary_platform, "OTHER"))
    .map((field) => ({ ...field, label: fieldLabel(config, field.key, field.fallback) }));
  const extraFields = deliveryItems.map((item) => ({
    ...item,
    label: `${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`,
    display: formatExtraDisplayValue(item.value, config[item.key]?.options) || "-",
  }));
  const status = <FieldConfigStatus scope={`DELIVERY_${order?.order_id ?? "none"}_${title}`} ready={ready} error={error} retry={retry} />;
  if (mobile && !editing) {
    const fields = [
      ...visibleFields.filter(({ value }) => value !== "-" && value !== ""),
      ...extraFields.map(({ key, label, display }) => ({ key, label, value: display })),
    ];
    if (!fields.length && !error && ready) return null;
    return <div className="order-detail__meta-group">
      <div className="order-detail__meta-group-title">{title}</div>
      {status}
      <H5DetailFields fields={fields} />
    </div>;
  }
  return (
    <div className="order-detail__meta-group" role="group" aria-label={title}>
      <div className="order-detail__meta-group-title">{title}</div>
      {status}
      <OrderDetailDescriptions columns={3}>
        {visibleFields.map((field) => (
            <Descriptions.Item key={field.key} label={field.label}>
              {editing && field.key === "delivery_responsible_ids" ? (
                (() => {
                  const storedIds = Array.isArray(editableValues[field.key]) ? editableValues[field.key] as number[] : [];
                  const operatorIds = storedIds.length ? storedIds : defaultOperatorIds;
                  return (
                    <Select
                      mode="multiple"
                      aria-label="编辑交付操作人"
                      className="order-detail__delivery-responsible ui-select-wrap-values"
                      value={operatorIds}
                      options={employeeOptions}
                      showSearch
                      optionFilterProp="label"
                      filterOption={filterEmployee}
                      placeholder="默认当前员工，可多选"
                      onChange={(next) => onExtraChange?.(field.key, next.length ? next : operatorIds)}
                    />
                  );
                })()
              ) : editing && ["intermediary_platform", "intermediary_type", "compensation_type"].includes(field.key) ? (
                <Select
                  aria-label={`编辑${field.fallback}`}
                  allowClear
                  value={editableValues[field.key] == null || editableValues[field.key] === "" ? undefined : String(editableValues[field.key])}
                  showSearch
                  optionFilterProp="label"
                  defaultActiveFirstOption
                  placeholder={requiresCompensation && field.key === "compensation_type" ? "请选择包赔类型" : "可选填"}
                  options={selectOptions(optionsByField[field.key] ?? [], editableValues[field.key])}
                  onChange={(value: string | undefined) => {
                    onExtraChange?.(field.key, value ?? null);
                    if (field.key === "intermediary_platform" && !hasOptionBehavior(platformOptions, value, "OTHER") && editableValues.intermediary_platform_other) {
                      onExtraChange?.("intermediary_platform_other", null);
                    }
                  }}
                />
              ) : editing ? (
                <Input
                  aria-label={`编辑${field.fallback}`}
                  inputMode={field.key === "bound_phone" ? "tel" : undefined}
                  autoComplete="off"
                  suffix={expanded && field.key === "bound_phone" ? <CopyableValue inline buttonOnly label={field.label} value={String(field.value)} /> : undefined}
                  value={field.value === "-" ? "" : String(field.value)}
                  onChange={(event) => {
                    onExtraChange?.(field.key, event.target.value);
                    if (field.key === "bound_phone" && (direction === "SELL" || !hasSale)) {
                      onProfileChange?.({ bound_phone: event.target.value });
                    }
                  }}
                />
              ) : expanded && field.key === "bound_phone" && field.value !== "-"
                ? <CopyableValue inline label={field.label} value={String(field.value)} /> : field.value}
            </Descriptions.Item>
          ))}
      </OrderDetailDescriptions>
      {deliveryItems.length ? (
        <OrderDetailDescriptions columns={3}>
          {extraFields.map((item) => (
            <Descriptions.Item key={item.key} label={item.label}>
              {editing && item.status === "active" ? (
                <OrderDetailCustomFieldInput
                  label={item.label}
                  definition={config[item.key]}
                  value={customValues[item.key] ?? item.value}
                  onChange={(value) => direction === "SELL"
                    ? onSaleEventExtraChange?.(item.key, value)
                    : onExtraChange?.(item.key, value)}
                />
              ) : item.display}
            </Descriptions.Item>
          ))}
        </OrderDetailDescriptions>
      ) : null}
    </div>
  );
}

