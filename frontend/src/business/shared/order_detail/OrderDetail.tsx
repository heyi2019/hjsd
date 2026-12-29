import { DetailLoading } from "@/shared/ui/PageLoading";
import type { Pool } from "@/shared/api/types/finance";
import { PARTY_ROLE_LABEL } from "@/shared/lib/labels";
import { Spin, Typography } from "antd";
import type { FormInstance } from "antd";
import { useMemo } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
import type { AccountExecutionDetail, AccountExecutionEvent, OrderDetailOperationRow } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { formatDateTimeMinute } from "../../../shared/lib/format";
import { currentDevUser, type NormalizedError } from "../../../shared/api/client";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { ErrorBanner } from "../../../shared/ui";
import { useSession } from "../../../shared/state/session";
import { OrderDetailView } from "./OrderDetailView";
import type { DesktopOrderDetailSummary } from "./DesktopOrderDetail";
import { ImageOriginalContext, type ImageOriginalLoader } from "./images/imageOriginalContext";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import {
  type OrderEventDraft,
  type OrderOperationDraft,
  type OrderDetailMeta,
  type OrderPartyLink,
  OPERATION_TYPE_BY_KEY,
} from "./OrderDetail.shared";
import type { OrderDraft } from "./editing/editor-types";
import type { PartyAddition } from "./editing/editor-types";

function renderOrderParties(
  parties: OrderPartyLink[],
  onPartyClick?: (party: OrderPartyLink) => void,
  canReadCustomer = false,
  canReadCounterparty = false,
  compact = false,
): React.ReactNode {
  if (!parties.length) return "-";
  const fields = parties.map((party) => {
    const customer = party.entityType === "customer";
    const label = PARTY_ROLE_LABEL[party.role] ?? party.role;
    const text = compact ? party.display_name : `${customer ? "客户" : "合作方"}（${label}）：${party.display_name}`;
    const value = onPartyClick && (customer ? canReadCustomer : canReadCounterparty)
      ? <Typography.Link href="#" onClick={(event) => {
          event.preventDefault();
          onPartyClick(party);
        }}>{text}</Typography.Link>
      : <span>{text}</span>;
    return { key: `${party.entityType}:${party.id}:${party.role}`, label, value };
  });
  if (compact) return <H5DetailFields fields={fields} />;
  return <span>{fields.map(({ key, value }, index) => (
    <span className="order-detail__party" key={key}>{value}{index < fields.length - 1 ? "、" : null}</span>
  ))}</span>;
}

export function groupOperationEvents(events: AccountExecutionEvent[]): Record<string, AccountExecutionEvent[]> {
  const entries = Object.entries(OPERATION_TYPE_BY_KEY);
  const groups: Record<string, AccountExecutionEvent[]> = Object.fromEntries(entries.map(([key]) => [key, []]));
  const keyByType = new Map(entries.map(([key, type]) => [type, key]));
  for (const event of events) {
    if (event.event_type !== "OPERATE" || !event.operation_type) continue;
    const key = keyByType.get(event.operation_type);
    if (key) groups[key].push(event);
  }
  for (const rows of Object.values(groups)) {
    rows.sort((left, right) => String(right.occurred_at ?? "").localeCompare(String(left.occurred_at ?? "")));
  }
  return groups;
}

export function OrderDetail({
  row,
  detail,
  contextOrderId,
  loading,
  editing,
  eventDrafts,
  operationDrafts,
  onEventEdit,
  onOperationEdit,
  onAddOperationRow,
  onRemoveOperationRow,
  onProfileChange,
  orderDrafts,
  onOrderEdit,
  onOrderExtraChange,
  partyDrafts,
  onPartyEdit,
  onPartyClick,
  onCashflowChanged,
  pools = [],
  employees = [],
  operatorUsername = currentDevUser(),
  extraForm,
  onSave,
  onCancel,
  saving,
  saveError,
  h5EditFooter,
  tabbed,
  desktopSummary,
}: {
  row: Account;
  detail?: AccountExecutionDetail;
  /** 详情展开的订单主键；传入后所有操作、资金、分润只取这一单。 */
  contextOrderId?: number | null;
  loading: boolean;
  editing?: Account | null;
  saveError?: NormalizedError | null;
  eventDrafts?: Record<number, OrderEventDraft>;
  operationDrafts?: Partial<Record<string, OrderOperationDraft>>;
  onEventEdit?: (event: AccountExecutionEvent, changes: { amount?: string; note?: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }) => void;
  onOperationEdit?: (key: string, changes: Partial<OrderOperationDraft>) => void;
  onAddOperationRow?: (operationType: NonNullable<OrderOperationDraft["operation_type"]>) => void;
  onRemoveOperationRow?: (key: string) => void;
  onProfileChange?: (changes: Partial<Account>) => void;
  orderDrafts?: Record<number, OrderDraft>;
  onOrderEdit?: (orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) => void;
  onOrderExtraChange?: (orderId: number, key: string, value: unknown) => void;
  partyDrafts?: Record<number, PartyAddition[]>;
  onPartyEdit?: (orderId: number, addition: PartyAddition) => void;
  pools?: Pool[];
  employees?: EmployeeOption[];
  operatorUsername?: string;
  onPartyClick?: (party: OrderPartyLink) => void;
  onCashflowChanged?: () => void | Promise<void>;
  extraForm?: FormInstance;
  onSave?: () => void;
  onCancel?: () => void;
  saving?: boolean;
  h5EditFooter?: boolean;
  tabbed?: boolean;
  desktopSummary?: DesktopOrderDetailSummary;
}) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const compact = mobile && !editing;
  const canReadCustomer = can("customer.read");
  const canReadCounterparty = can("counterparty.read");
  const optionSets = useOptionSetResource("INTERMEDIARY_PLATFORM", Boolean(editing));
  const selectedOrderId = contextOrderId ?? row.source_order_id;
  // 展开详情是订单级：即便调用方误传了账号聚合快照，这里也再次按订单主键收口，
  // 防止同一账号的寄售/回收/提号订单串入当前订单的资金、分润和操作明细。
  const scopedDetail = useMemo(
    () => detail && selectedOrderId != null
      ? { ...detail, orders: detail.orders.filter((order) => order.order_id === selectedOrderId) }
      : detail,
    [detail, selectedOrderId],
  );
  const contextOrder = useMemo(
    () => scopedDetail?.orders.find((order) => order.order_id === selectedOrderId),
    [scopedDetail, selectedOrderId],
  );
  const sourceOrderNo = contextOrder?.order_no ?? row.source_order_no;
  const accountSnapshot = useMemo(() => {
    if (editing) return editing;
    const account = scopedDetail?.account ?? row;
    if (!scopedDetail?.image_versions || scopedDetail.image_previews) return account;
    // 结束编辑后可能仍持有原始快照。只读区域继续走缩略图，不能修改用于并发校验的原值。
    const preview = { ...account };
    for (const field of ["secondary_images", "wallet_realname_images", "account_images"] as const) {
      const images = account[field];
      const versions = scopedDetail.image_versions[field];
      if (images && versions) preview[field] = images.map((src, index) =>
        src.startsWith("data:video/") ? `deferred-video:${versions[index]}` : `deferred-image:${versions[index]}`);
    }
    return preview;
  }, [editing, scopedDetail, row]);

  const detailView = scopedDetail?.detail_view;
  const eventById = useMemo(
    () => new Map((scopedDetail?.orders ?? []).flatMap((order) => order.events).map((event) => [event.id, event] as const)),
    [scopedDetail],
  );
  const executionRows = useMemo(() => (detailView?.execution_rows ?? []).map((row) => ({
    key: row.key,
    orderId: row.order_id,
    category: row.category,
    action: row.action,
    occurredAt: formatDateTimeMinute(row.occurred_at),
    amount: row.amount ?? "-",
    operator: row.operator,
    note: row.note,
    platform: row.platform,
    operatorUserIds: row.operator_user_ids,
    event: row.event_id == null ? undefined : eventById.get(row.event_id),
  })), [detailView, eventById]);
  const operationEvents = useMemo(
    () => groupOperationEvents((scopedDetail?.orders ?? []).flatMap((order) => order.events)),
    [scopedDetail],
  );
  const operationRows = detailView?.operation_rows;
  const { consignment, unlist, description, images } = useMemo(() => {
    // 同类记录沿用接口顺序中的第一条。
    const first: Partial<Record<"consignment" | "unlist" | "description" | "images", OrderDetailOperationRow>> = {};
    for (const row of operationRows ?? []) {
      const { key } = row;
      if (key === "consignment" || key === "unlist" || key === "description" || key === "images") {
        first[key] ??= row;
        if (first.consignment && first.unlist && first.description && first.images) break;
      }
    }
    return first;
  }, [operationRows]);

  const meta = useMemo<OrderDetailMeta>(() => ({
    orderId: contextOrder?.order_id,
    sourceOrderNo: sourceOrderNo ?? null,
    listedPlatform: consignment?.content ?? "-",
    listedAt: formatDateTimeMinute(consignment?.occurred_at),
    listedOperator: consignment?.operator ?? "-",
    unlistedPlatform: unlist?.content ?? "-",
    unlistedAt: formatDateTimeMinute(unlist?.occurred_at),
    unlistedOperator: unlist?.operator ?? "-",
    descriptionAt: formatDateTimeMinute(description?.occurred_at),
    descriptionOperator: description?.operator ?? "-",
    imagesAt: formatDateTimeMinute(images?.occurred_at),
    imagesOperator: images?.operator ?? "-",
    accountDescription: accountSnapshot.account_description || "-",
    orderParties: renderOrderParties((detailView?.parties ?? []).map((party) => ({ ...party, entityType: party.entity_type === "customer" ? "customer" as const : "counterparty" as const })), onPartyClick, canReadCustomer, canReadCounterparty, compact),
    orderExtras: detailView?.extras ?? [],
  }), [consignment, unlist, description, images, accountSnapshot, detailView, contextOrder, sourceOrderNo, onPartyClick, canReadCustomer, canReadCounterparty, compact]);

  const previewOrderId = selectedOrderId ?? scopedDetail?.orders[0]?.order_id;
  const loadOriginal = useMemo<ImageOriginalLoader | null>(() => {
    if (!scopedDetail || (!scopedDetail.image_previews && !scopedDetail.image_versions) || previewOrderId == null || editing) return null;
    // 相同凭证可能同时用于二次验证和钱包实名。只在当前已授权的订单快照内复用缩略图。
    const thumbnails = new Map<string, Promise<string>>();
    return (field, index, thumbnail) => {
      const version = scopedDetail.image_versions?.[field]?.[index];
      if (!thumbnail) return ordersApi.executionImage(previewOrderId, field, index, version);
      if (!version) return Promise.reject(new Error("图片版本缺失，请刷新详情"));
      const pending = thumbnails.get(version);
      if (pending) return pending;
      const request = ordersApi.executionImage(previewOrderId, field, index, version, true);
      thumbnails.set(version, request);
      void request.catch(() => thumbnails.delete(version));
      return request;
    };
  }, [scopedDetail, previewOrderId, editing]);
  if (loading && !detail) return <DetailLoading message="正在加载订单详情…" />;
  return (
    <ImageOriginalContext.Provider value={loadOriginal}>
    {loading && detail && <Spin size="small" aria-label="正在刷新订单详情" />}
    <ErrorBanner error={optionSets.error} onRetry={optionSets.retry} retrying={optionSets.loading} />
    {editing && !mobile && !desktopSummary && <ErrorBanner error={saveError} />}
    <OrderDetailView
      refreshing={loading}
      meta={meta}
      detail={scopedDetail}
      account={accountSnapshot}
      editing={editing}
      eventDrafts={eventDrafts}
      operationDrafts={operationDrafts}
      onEventEdit={onEventEdit}
      onOperationEdit={onOperationEdit}
      onAddOperationRow={onAddOperationRow}
      onRemoveOperationRow={onRemoveOperationRow}
      onProfileChange={onProfileChange}
      orderDrafts={orderDrafts}
      onOrderEdit={onOrderEdit}
      onOrderExtraChange={onOrderExtraChange}
      partyDrafts={partyDrafts}
      onPartyEdit={onPartyEdit}
      pools={pools}
      employees={employees}
      operatorUsername={operatorUsername}
      executionRows={executionRows}
      operationEvents={operationEvents}
      cashflowOrderId={selectedOrderId ?? scopedDetail?.orders[0]?.order_id}
      onCashflowChanged={onCashflowChanged}
      extraForm={extraForm}
      onSave={onSave}
      onCancel={onCancel}
      saving={saving}
      saveError={saveError}
      h5EditFooter={h5EditFooter}
      tabbed={tabbed}
      desktopSummary={desktopSummary}
    />
    </ImageOriginalContext.Provider>
  );
}
