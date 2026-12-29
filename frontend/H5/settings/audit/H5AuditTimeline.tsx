import type { AuditLogRow } from "@/shared/api/types/ops";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { H5SettingsIcon } from "../shared/H5SettingsIcon";

// 与桌面端采用相同的业务日期。同日放在工具栏，跨日仅在日期变化处显示。
export function sharedAuditDay(rows: AuditLogRow[]) {
  const date = rows[0]?.occurred_at?.slice(0, 10);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && rows.every(row => row.occurred_at?.startsWith(date))) return date;
}

export function H5AuditDay({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  return <time dateTime={date} className="h5-audit-day">{year}年{month}月{day}日</time>;
}

export function H5AuditTime({ value, day, previous }: {
  value?: string | null; day?: string; previous?: string | null;
}) {
  if (!value) return "-";
  const time = formatDateTimeMinute(value);
  const date = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
  return <>
    {!day && date && !previous?.startsWith(date) &&
      <span className="h5-audit-group"><H5AuditDay date={date} /></span>}
    <time dateTime={value}><H5SettingsIcon name="clock" size={13} />{date ? time.slice(11) : time}</time>
  </>;
}
