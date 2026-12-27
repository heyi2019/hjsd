import type { AuditLogRow } from "@/shared/api/types/ops";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { H5SettingsIcon, type H5SettingsIconName } from "../shared/H5SettingsIcon";

// 与桌面端采用相同的业务日期。跨日、缺失时间均保留逐条显示。
export function sharedAuditDay(rows: AuditLogRow[]) {
  const date = rows[0]?.occurred_at?.slice(0, 10);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && rows.every(row => row.occurred_at?.startsWith(date))) return date;
}

export function H5AuditDay({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  return <time dateTime={date} className="h5-audit-day">{year}年{month}月{day}日</time>;
}

export function H5AuditTime({ value, day }: { value?: string | null; day?: string }) {
  if (!value) return "-";
  const time = formatDateTimeMinute(value);
  return <time dateTime={value}><H5SettingsIcon name="clock" size={13} />{day ? time.slice(11) : time}</time>;
}

function actionIcon(action: string): H5SettingsIconName {
  if (action.startsWith("GAME_TYPE_")) return "game";
  if (/^(CASHFLOW_|DEPOSIT_|INSTALLMENT_PAYMENT|PAYROLL_PAYMENT)/.test(action)) return "money";
  if (action === "ACCOUNT_CREATE" || action === "ORDER_IMPORT") return "box";
  if (action.endsWith("_CREATE")) return "add";
  if (action.endsWith("_UPDATE")) return "pencil";
  return "note";
}

export function H5AuditIcon({ action }: { action?: string | null }) {
  return <H5SettingsIcon className="h5-audit-icon" name={actionIcon(action?.toUpperCase() ?? "")} size={20} />;
}
