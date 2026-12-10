import { Typography } from "antd";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../../../shared/state/session";
import type { AccountExecutionEvent } from "../../../shared/api/types/account-execution";
import type { EmployeeOption } from "../../../shared/api/types/org";

export const PARTY_ROLE_LABEL: Record<string, string> = {
  SELLER: "卖家",
  BUYER: "买家",
  CONSIGNOR: "寄售方",
  PEER: "同行",
  SUPPLIER: "供货方",
  PLATFORM: "平台",
  INSTALLMENT_CUSTOMER: "分期客户",
};

export type OrderOperationRow = {
  key: string;
  operationKey?: OrderOperationKey;
  action: string;
  content: ReactNode;
  occurredAt: string;
  operator: string;
  event?: AccountExecutionEvent;
  events?: AccountExecutionEvent[];
  ariaLabelSuffix?: string;
};

export type OrderExecutionCategory = "INBOUND" | "OPERATING" | "OUTBOUND";

export const OPERATION_CATEGORY_LABEL: Record<OrderExecutionCategory, string> = {
  INBOUND: "账号入库",
  OPERATING: "账号运营",
  OUTBOUND: "账号出库",
};

export type OrderExecutionRow = {
  key: string;
  orderId: number;
  category: OrderExecutionCategory;
  action: string;
  occurredAt: string;
  operator: string;
  amount: string;
  note: string;
  platform: string;
  operatorUserIds?: number[] | null;
  /** 建单入库展示行没有对应的业务事件，不参与编辑和资金处理。 */
  event?: AccountExecutionEvent;
};

/** 编辑态的事件草稿是详情内所有事件视图的唯一实时来源。 */
export function resolveExecutionPlatform(
  fallback: string,
  event: Pick<AccountExecutionEvent, "event_type" | "operation_type" | "form_extra"> | null | undefined,
  draft?: Pick<OrderEventDraft, "form_extra">,
  platformLabels?: ReadonlyMap<string, string>,
): string {
  if (!event || event.event_type !== "OPERATE") return fallback || "-";

  const hasDraftExtra = draft?.form_extra !== undefined;
  const extra = hasDraftExtra ? (draft.form_extra ?? {}) : (event.form_extra ?? {});
  if (event.operation_type === "UNLIST" && extra.platform_unlist_scope === "SYSTEM") return "本系统";

  const platforms = extra.consignment_platforms;
  if (Array.isArray(platforms)) {
    const snapshots = extra.consignment_platform_labels;
    const labels = snapshots && typeof snapshots === "object" && !Array.isArray(snapshots) ? snapshots as Record<string, unknown> : {};
    const value = platforms.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      .map((item) => {
        const code = item.trim();
        const snapshot = labels[code];
        return (typeof snapshot === "string" && snapshot.trim() ? snapshot : platformLabels?.get(code)) || code;
      }).join("、");
    return value || (hasDraftExtra ? "-" : fallback || "-");
  }
  return hasDraftExtra ? "-" : fallback || "-";
}

export type OrderPartyLink = {
  id: number;
  display_name: string;
  role: string;
  entityType: "customer" | "counterparty";
};

export type OrderDetailMeta = {
  orderId?: number;
  sourceOrderNo?: string | null;
  listedPlatform: string;
  listedAt: string;
  listedOperator: string;
  unlistedPlatform: string;
  unlistedAt: string;
  unlistedOperator: string;
  descriptionAt: string;
  descriptionOperator: string;
  imagesAt: string;
  imagesOperator: string;
  accountDescription: string;
  orderParties: ReactNode;
  orderExtras: Array<{ key: string; label: string; value: string; section: string }>;
};

/** 编辑态下单个事件的草稿值，由上层 InventoryPanel 持有。 */
export type OrderEventDraft = {
  amount: string;
  note: string | null;
  occurred_at: string;
  form_extra?: Record<string, unknown>;
  operator_user_ids?: number[];
};
export type OrderOperationKey = "consignment" | "unlist" | "description" | "images";
export type OrderOperationType = "IMAGE" | "DESCRIPTION" | "CONSIGNMENT" | "UNLIST";
export type OrderOperationDraft = {
  occurred_at: string;
  form_extra: Record<string, unknown>;
  operator_user_ids?: number[];
  operation_type?: OrderOperationType;
};
/** 运营动作 key ↔ 事件 operation_type 映射唯一源：父组件筛事件、子组件编辑草稿共用。 */
export const OPERATION_TYPE_BY_KEY: Record<OrderOperationKey, OrderOperationType> = {
  consignment: "CONSIGNMENT", unlist: "UNLIST", description: "DESCRIPTION", images: "IMAGE",
};
export const OPERATION_KEY_BY_TYPE: Record<OrderOperationType, OrderOperationKey> = {
  CONSIGNMENT: "consignment", UNLIST: "unlist", DESCRIPTION: "description", IMAGE: "images",
};
export type OrderEmployeeOption = EmployeeOption;

const EDITABLE_CASHFLOW_EVENTS = new Set(["BUY", "SELL", "REBATE"]);

export function isEditableCashflowEvent(event: AccountExecutionEvent): boolean {
  return Boolean(event.cashflows?.length && EDITABLE_CASHFLOW_EVENTS.has(event.event_type));
}

/** 编辑态才出现的板块内标题。只读态标题由 Tab 标签承载，板块内不重复。 */
export function OrderSectionHeading({ title }: { title: ReactNode }) {
  return <div className="order-detail__section-heading"><Typography.Text strong>{title}</Typography.Text></div>;
}


export function missingOrderCustomerRole(order: { order_type: string; customers?: { role: string }[] }): "SELLER" | "CONSIGNOR" | null {
  const role = order.order_type === "HS" ? "SELLER" : order.order_type === "DG" ? "CONSIGNOR" : null;
  return role && !order.customers?.some((customer) => customer.role === role) ? role : null;
}

export function formatOrderCustomers(customers: { name: string; role: string }[] | undefined): string {
  return (customers ?? []).map(({ name, role }) => `${PARTY_ROLE_LABEL[role] ?? role} ${name}`).join(" · ");
}

export function CustomerLinks({ customers, showRole = true, separator = " · " }: { customers?: { id?: number; name: string; role?: string }[]; showRole?: boolean; separator?: string }) {
  const { can } = useSession();
  if (!customers?.length) return null;
  return <>{customers.map((customer, index) => <Fragment key={`${customer.id ?? index}-${customer.role ?? ""}`}>
    {index > 0 && separator}{showRole && customer.role && `${PARTY_ROLE_LABEL[customer.role] ?? customer.role} `}
    {customer.id && can("customer.read") ? <Link to={`/customers?customer_id=${customer.id}`} onClick={(event) => event.stopPropagation()}>{customer.name}</Link> : customer.name}
  </Fragment>)}</>;
}
