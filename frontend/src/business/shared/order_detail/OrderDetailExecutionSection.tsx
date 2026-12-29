import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Input, Space } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { DesktopOrderDetailContext } from "./DesktopOrderDetail";
import { useContext, useMemo } from "react";
import type { ColumnsType } from "antd/es/table";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import type { AccountExecutionEvent, AccountExecutionOrder } from "../../../shared/api/types/account-execution";
import type { OrderDraft } from "./editing/editor-types";
import { DateField, MoneyText, Select } from "../../../shared/ui";
import { OrderDetailMoneyInput } from "./OrderDetailMoneyInput";
import {
  OrderDetailSection,
  OPERATION_CATEGORY_LABEL,
  canEditCashflowAmount,
  isEditableCashflowEvent,
  resolveExecutionPlatform,
  type OrderEmployeeOption,
  type OrderEventDraft,
  type OrderExecutionCategory,
  type OrderExecutionRow,
} from "./OrderDetail.shared";
import { useOrderOperatorOptions } from "./useOrderOperatorOptions";
import { currentDevUser } from "../../../shared/api/client";
import { useOptionSetWithHistory } from "@/shared/lib/options/optionSets";

/** 无事件的入库行可编辑订单，其他派生记录只读。 */
function historyOnly(item: OrderExecutionRow) {
  return !item.event && item.category !== "INBOUND";
}

type ExecutionProps = {
  rows: OrderExecutionRow[];
  order?: AccountExecutionOrder;
  editing?: boolean;
  eventDrafts?: Record<number, OrderEventDraft>;
  onEventEdit?: (event: AccountExecutionEvent, changes: { amount?: string; note?: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }) => void;
  orderDrafts?: Record<number, OrderDraft>;
  onOrderEdit?: (orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) => void;
  onOrderExtraChange?: (orderId: number, key: string, value: unknown) => void;
  employees: OrderEmployeeOption[];
  operatorUsername?: string;
};

export function OrderDetailExecutionSection(props: ExecutionProps) {
  return (
    <OrderDetailSection className="order-detail__section--execution inventory-execution-list" title="操作明细" mobileLazy={!props.editing}>
      <ExecutionTable {...props} />
    </OrderDetailSection>
  );
}

function ExecutionTable({
  rows,
  order,
  editing,
  eventDrafts,
  onEventEdit,
  orderDrafts,
  onOrderEdit,
  onOrderExtraChange,
  employees,
  operatorUsername = currentDevUser(),
}: ExecutionProps) {
  const expanded = useContext(DesktopOrderDetailContext);
  const platformOptions = useOptionSetWithHistory("INTERMEDIARY_PLATFORM");
  const platformLabels = useMemo(() => new Map((platformOptions ?? []).map((option) => [option.value, option.label])), [platformOptions]);
  const { employeeOptions, defaultOperatorIds } = useOrderOperatorOptions(editing ? employees : undefined, operatorUsername);
  const columns = useMemo<ColumnsType<OrderExecutionRow>>(() => [
    {
      title: "操作分类",
      dataIndex: "category",
      key: "category",
      render: (value: OrderExecutionCategory) => expanded ? <span className="desktop-order-detail__category">{OPERATION_CATEGORY_LABEL[value]}</span> : OPERATION_CATEGORY_LABEL[value],
    },
    { title: "动作", dataIndex: "action", key: "action" },
    {
      title: "平台",
      dataIndex: "platform",
      key: "platform",
      render: (value: string, item) => resolveExecutionPlatform(value, item.event, item.event ? eventDrafts?.[item.event.id] : undefined, platformLabels),
    },
    {
      title: "动作时间",
      dataIndex: "occurredAt",
      key: "occurredAt",
      className: editing ? undefined : "ui-table-date",
      render: (value: string, item) => {
        const event = item.event;
        if (!editing || historyOnly(item) || (event ? event.can_edit_funding === false : order?.can_shift_dates === false)) return value;
        if (event?.offset_event_id != null && event.cashflows?.length) return value;
        const draftValue = event
          ? eventDrafts?.[event.id]?.occurred_at ?? event.occurred_at ?? ""
          : orderDrafts?.[item.orderId]?.occurred_at || value;
        const updateTime = (next: Dayjs | null) => {
          const changes = { occurred_at: next?.format("YYYY-MM-DDTHH:mm:ss") ?? "" };
          if (event) onEventEdit?.(event, changes);
          else onOrderEdit?.(item.orderId, changes);
        };
        return (
          <DateField
            allowClear={!(order && event && isEditableCashflowEvent(event))}
            showTime={{ format: "HH:mm" }}
            format="YYYY-MM-DD HH:mm"
            minuteStep={1}
            aria-label={`编辑执行时间 ${item.action}`}
            value={draftValue ? dayjs(draftValue) : null}
            onChange={updateTime}
          />
        );
      },
    },
    {
      title: "操作人",
      dataIndex: "operator",
      key: "operator",
      render: (value: string, item) => {
        const event = item.event;
        if (!editing || historyOnly(item)) return value;
        if (!event || item.category === "INBOUND") {
          const draftIds = orderDrafts?.[item.orderId]?.form_extra?.business_responsible_ids as number[] | undefined;
          const storedIds = item.operatorUserIds ?? [];
          const operatorIds = draftIds ?? (storedIds.length ? storedIds : defaultOperatorIds);
          return (
            <Space wrap><MultipleOperatorSelect
              ariaLabel={`编辑执行操作人 ${item.action}`}
              value={operatorIds}
              options={employeeOptions}
              placeholder={value}
              onChange={(ids) => onOrderExtraChange?.(item.orderId, "business_responsible_ids", ids)}
            />{draftIds === undefined && !storedIds.length && defaultOperatorIds.length > 0 && <LocalActionButton type="link" size="small" onDraftChange={() => onOrderExtraChange?.(item.orderId, "business_responsible_ids", defaultOperatorIds)}>关联当前操作人</LocalActionButton>}</Space>
          );
        }
        if (event.can_edit_funding === false) return value;
        const draftIds = eventDrafts?.[event.id]?.operator_user_ids;
        const operatorIds = draftIds ?? (event.operator_user_ids?.length ? event.operator_user_ids : defaultOperatorIds);
        const linked = order && isEditableCashflowEvent(event);
        return (
          <MultipleOperatorSelect
            value={operatorIds}
            options={employeeOptions}
            placeholder={linked && draftIds ? "选择操作人" : value}
            onChange={(ids) => onEventEdit?.(event, { operator_user_ids: linked || ids.length ? ids : operatorIds })}
          />
        );
      },
    },
    {
      title: "金额",
      dataIndex: "amount",
      key: "amount",
      align: "right",
      render: (value: string, item) => {
        const event = item.event;
        if (!editing || !event || !canEditCashflowAmount(event, order)) return value === "-" ? value : <MoneyText value={value} yuan={expanded} />;
        return (
          <OrderDetailMoneyInput
            label={`编辑执行金额 ${item.action}`}
            positive={Boolean(order)}
            value={eventDrafts?.[event.id]?.amount ?? value}
            onChange={(nextValue) => onEventEdit?.(event, { amount: nextValue })}
          />
        );
      },
    },
    {
      title: "备注",
      dataIndex: "note",
      key: "note",
      className: editing ? undefined : "ui-table-note",
      render: (value: string, item) => {
        const event = item.event;
        if (!editing || historyOnly(item)) return value || "-";
        if (!event) {
          return (
            <Input
              aria-label={`编辑执行备注 ${item.action}`}
              value={orderDrafts?.[item.orderId]?.note ?? (value === "-" ? "" : value)}
              onChange={(inputEvent) => onOrderEdit?.(item.orderId, { note: inputEvent.target.value })}
            />
          );
        }
        return <Input placeholder={expanded ? "请输入备注" : undefined} aria-label={`编辑执行备注 ${item.action}`} value={eventDrafts?.[event.id]?.note ?? event.note ?? ""} onChange={(inputEvent) => onEventEdit?.(event, { note: inputEvent.target.value })} />;
      },
    },
  ], [expanded, defaultOperatorIds, editing, eventDrafts, employeeOptions, onEventEdit, onOrderEdit, onOrderExtraChange, order, orderDrafts, platformLabels]);

  return <H5DetailTable records={editing ? "edit" : true} compact ariaLabel="操作明细" className="inventory-execution-table" columns={columns} rows={rows} rowKey="key" />;
}

function MultipleOperatorSelect({
  ariaLabel = "编辑执行操作人",
  value,
  options,
  placeholder,
  onChange,
}: {
  ariaLabel?: string;
  value: number[];
  options: Array<{ value: number; label: string; disabled: boolean }>;
  placeholder: string;
  onChange: (ids: number[]) => void;
}) {
  return (
    <Select
      className="inventory-edit-operator"
      mode="multiple"
      aria-label={ariaLabel}
      showSearch
      optionFilterProp="label"
      placeholder={placeholder}
      value={value}
      options={options}
      onChange={onChange}
    />
  );
}
