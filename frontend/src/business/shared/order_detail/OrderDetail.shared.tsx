import { useContext } from "react";
import { IdcardOutlined, SwapOutlined, LineChartOutlined, WalletOutlined, PieChartOutlined, TeamOutlined, HistoryOutlined } from "@ant-design/icons";
import { DesktopOrderDetailContext } from "./DesktopOrderDetail";
import type { ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5OrderDisclosure, type OrderSectionTitle } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import type { AccountExecutionEvent, AccountExecutionOrder, OrderDetailExecutionRow } from "../../../shared/api/types/account-execution";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { HelpHint } from "@/shared/ui/HelpHint";
import { DetailSectionHeading } from "@/shared/ui/details/DetailSectionHeading";

export type OrderOperationRow = {
  key: string;
  operationKey?: OrderOperationKey;
  platformLocked?: boolean;
  action: string;
  content: ReactNode;
  occurredAt: string;
  operator: string;
  event?: AccountExecutionEvent;
  events?: AccountExecutionEvent[];
  ariaLabelSuffix?: string;
};

export type OrderExecutionCategory = OrderDetailExecutionRow["category"];

export const OPERATION_CATEGORY_LABEL: Record<OrderExecutionCategory, string> = {
  INBOUND: "账号入库",
  OPERATING: "账号运营",
  OUTBOUND: "账号出库",
  DELIVERY: "订单交付",
  CHANGE: "订单变更",
  FINANCE: "资金收支",
  REBATE: "返点",
  DEPOSIT: "押金",
  INSTALLMENT: "分期",
  PROFILE: "资料修改",
  ALLOCATION: "分润",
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

/** 同一笔交易在资金和操作两处共用金额限制，其余校验由保存事务执行。 */
export function canEditCashflowAmount(event: AccountExecutionEvent, order?: AccountExecutionOrder): boolean {
  if (event.can_edit_funding === false || !isEditableCashflowEvent(event)) return false;
  if (!order) return true;
  return event.is_posted && event.cashflows?.length === 1 && event.offset_event_id == null
    && !order.events.some(item => item.offset_event_id === event.id && (item.event_type !== "CANCEL" || Number(item.amount) <= 0));
}

/** 手机端的操作按钮放在展开区内，避免点击操作时切换折叠状态。 */
const sectionIcons = {
  游戏账号信息: IdcardOutlined, 交付信息: SwapOutlined, 运营信息: LineChartOutlined,
  资金明细: WalletOutlined, 参与方信息: TeamOutlined, 分润信息: PieChartOutlined, 操作明细: HistoryOutlined,
};

export function OrderDetailSection({ title, label = title, className, aside, titleHelp, mobileLazy, children }: {
  title: OrderSectionTitle;
  label?: string;
  className: string;
  aside?: ReactNode;
  titleHelp?: ReactNode;
  mobileLazy?: boolean;
  children: ReactNode;
}) {
  const mobile = useH5Viewport();
  const expanded = useContext(DesktopOrderDetailContext);
  const Icon = sectionIcons[title as keyof typeof sectionIcons];
  const heading = titleHelp ? <HelpHint label={label} text={label}>{titleHelp}</HelpHint> : label;
  return <div className={`order-detail__section ${className}`}>
    {mobile
      ? <H5OrderDisclosure key={mobileLazy ? "lazy" : "open"} title={title} label={label} lazy={mobileLazy}>
          {aside && <div className="h5-order-section-actions">{aside}</div>}
          {children}
        </H5OrderDisclosure>
      : <><DetailSectionHeading title={expanded && Icon ? <><Icon />{heading}</> : heading} aside={aside} />{children}</>}
  </div>;
}

export function missingOrderCustomerRole(order: { order_type: string; customers?: { role: string }[] }): "SELLER" | "CONSIGNOR" | null {
  const role = order.order_type === "HS" ? "SELLER" : order.order_type === "DG" ? "CONSIGNOR" : null;
  return role && !order.customers?.some((customer) => customer.role === role) ? role : null;
}
