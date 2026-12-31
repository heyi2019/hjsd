import { proofSummary } from "@/shared/lib/proofSummary";
import type { ReactNode } from "react";
import type { ProfitNotificationDetail } from "@/shared/api/notifications.api";
import type { ProofCheck } from "@/shared/api/proofChecks.api";
import type { useProofReminders } from "./useProofReminders";
import { isProfitNotification } from "./notificationCategories";
import type { NotificationItem } from "@/shared/api/types/common";
import { ShoppingCartOutlined, BellOutlined, DatabaseOutlined, ScheduleOutlined, SafetyCertificateOutlined, InboxOutlined } from "@ant-design/icons";
import { formatDateTimeMinute, money } from "../../shared/lib/format";

const reminderIcons = new Map([
  ["INVENTORY_AGING", DatabaseOutlined],
  ["INSTALLMENT_OVERDUE", ScheduleOutlined],
  ["INSTALLMENT_DUE", ScheduleOutlined],
  ["INSTALLMENT_FOLLOWUP", ScheduleOutlined],
  ["INSTALLMENT_MISSED", ScheduleOutlined],
  ["DEPOSIT_OUTSTANDING", SafetyCertificateOutlined],
]);


type RowProps = {
  readAt?: string | null;
  preview?: boolean;
  proof?: boolean;
  disabled?: boolean;
  busy?: boolean;
  description?: string | null;
  onOpen: () => void;
  children: ReactNode;
  summary?: ReactNode;
  retry?: boolean;
};

export function NotificationRow({ readAt, preview, proof, disabled, busy, description, onOpen, children, summary, retry }: RowProps) {
  const className = preview ? "h5-latest-messages__row" : "notification__button notification__message";
  const button = <button type="button" className={className + (proof ? " notification__proof" : "")}
    aria-description={description ?? undefined} disabled={disabled || busy} aria-busy={busy} onClick={onOpen}>
    {children}
    <span className={readAt ? "notification__read" : "notification__unread"}>{readAt ? "已读" : "未读"}</span>
    {summary}
    {retry && <span className="notification__retry">重试</span>}
  </button>;
  return preview || !proof ? button : <li>{button}</li>;
}

function profitSummary(item: NotificationItem, detail?: ProfitNotificationDetail, pending?: boolean) {
  if (!detail) return pending ? "订单详情加载中" : "订单详情暂不可用";
  const label = item.notification_type === "PROFIT_PENDING" && !item.completed_label ? "待分配利润" : "可分配利润";
  const amount = detail.allocatable_profit !== null ? money(detail.allocatable_profit)
    : detail.rule_configured === false ? "未配置分润规则" : "未配置公司比例";
  const allocation = detail.allocation_block_reason ?? (detail.needs_adjustment ? "分润待调整" : label + " " + amount);
  return `成本 ${money(detail.cost_amount)} · 售出 ${money(detail.sale_amount)} · ${allocation}`;
}

export function MessageRow({ item, mobile, detail, pending, message, ...row }: Pick<RowProps, "disabled" | "description" | "onOpen"> & {
  item: NotificationItem; mobile?: boolean; detail?: ProfitNotificationDetail; pending: boolean; message: string;
}) {
  const isProfit = isProfitNotification(item);
  const Icon = isProfit ? ShoppingCartOutlined : reminderIcons.get(item.notification_type ?? "") ?? BellOutlined;
  const title = item.completed_label === "已分配" && item.notification_type === "PROFIT_PENDING"
    ? "订单 " + item.entity_id + " · 分润已分配" : message;
  return <NotificationRow {...row} readAt={item.read_at} summary={<>
    <span className="notification__details">{isProfit ? profitSummary(item, detail, pending) : ""}</span>
    <span className="notification__time">通知时间 {formatDateTimeMinute(item.created_at)}</span>
  </>}>
    {!mobile && <Icon className="message-icon" data-kind={item.notification_type} aria-hidden />}
    <span className="notification__title" title={title}>{item.is_pinned && <strong>{mobile ? "置顶 · " : "置顶"}</strong>}{title}</span>
  </NotificationRow>;
}

export function ProofRow({ row, source, expanded, mobile, navigate }: {
  row: ProofCheck; source: ReturnType<typeof useProofReminders>; expanded: boolean;
  mobile?: boolean; navigate?: (path: string) => void;
}) {
  const issue = row.issues.map(code => ({
    mismatch: "金额不符", duplicate: "疑似重复", missing: "缺少凭证", unreadable: "金额未识别",
  })[code]).join("、");
  const images = proofSummary(row);
  const done = !!row.reviewed_at;
  const title = [row.order_no, row.flow_no, issue || "凭证待核实"].filter(Boolean).join(" · ");
  const retry = source?.failed === row.flow_no;
  return <NotificationRow proof preview={!expanded} readAt={row.read_at} retry={retry}
    description={done ? "查看核对记录" : "去核对"} busy={source?.isPending(row)}
    onOpen={() => void source?.open(row, () => navigate?.("/funds?tab=reconciliations&proof=" + encodeURIComponent(row.flow_no) + (done ? "&reviewed=1" : "")))}>
    {(!mobile || !expanded) && <SafetyCertificateOutlined aria-hidden className={expanded ? "message-icon" : "h5-latest-messages__icon"} />}
    <span className="notification__title">{title}</span>
    <span className="notification__details notification__proof-summary">
      <span>流水 {money(row.amount)}</span>
      {row.proof_amount != null && <span>{images.length > 1 ? "凭证合计" : "凭证"} {money(row.proof_amount)}</span>}
      {row.difference != null && row.issues.includes("mismatch") &&
        <strong>差额 {row.difference.startsWith("-") ? "" : "+"}{money(row.difference)}</strong>}
      {expanded && (images.length > 1 || row.proof_amount == null) && images.map(label => <span key={label}>{label}</span>)}
      {row.proof_amount == null && <span>{row.pool_name}</span>}
    </span>
    <span className="notification__time">{row.reviewed_at ? "核对时间 " + formatDateTimeMinute(row.reviewed_at)
      : row.scanned_at ? "识别时间 " + formatDateTimeMinute(row.scanned_at) : "流水日期 " + row.occurred_on}</span>
  </NotificationRow>;
}
