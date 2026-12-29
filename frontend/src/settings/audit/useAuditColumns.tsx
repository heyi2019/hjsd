import { Popover, Typography } from "antd";
import { auditFundFields, auditActorName, auditConfigName, auditObjectName, auditReason } from "./auditLabels";
import { auditActionLabel } from "./auditHelpers";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import type { ColumnsType } from "antd/es/table";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { configItemLabel } from "../configCatalog";
import type { AuditNavigation } from "./useAuditNavigation";
import type { AuditQuery } from "./useAuditQuery";
import { AuditAction, AuditChange } from "./AuditChange";
import { H5AuditTime, sharedAuditDay } from "@h5/settings/audit/H5AuditTimeline";

export function useAuditColumns(query: AuditQuery, recoveryLink: AuditNavigation["recoveryLink"], mobile: boolean) {
  const {
    page, pageSize, configItem, entityType, entityId, action, actor, fromDate, toDate, objectNames,
    display, entityTypeLabel
  } = query;
  const withCode = (key: string, label: string, code?: string | null) =>
    display.get(key) === "1" && code && code !== label ? `${label}（${code}）` : label;
  const { arrange: arrangeColumns, isVisible } = useListViewColumns("AUDIT_LOG");
  // 未展示时间时，用仍可见的对象区分同一操作人的连续记录。
  const summaryKey = isVisible("occurred_at") ? "occurred_at" : isVisible("entity_id") ? "entity_id" : "entity_type";
  const day = mobile && !query.error && summaryKey === "occurred_at" ? sharedAuditDay(query.rows) : undefined;
  const objectName = (row: AuditLogRow) => {
    const type = row.entity_type ?? "";
    return auditObjectName(objectNames, type, row.entity_id ?? "", entityTypeLabel(type) || "对象", row.after, row.before, row.installment_display_period);
  };
  const columns: ColumnsType<AuditLogRow> = [
    { title: "时间", dataIndex: "occurred_at",
      shouldCellUpdate: mobile ? undefined : (row, previous) => row.occurred_at !== previous.occurred_at,
      width: 120, render: (v: string | null | undefined, _row, index) => mobile ? <H5AuditTime value={v} day={day} previous={query.rows[index - 1]?.occurred_at} /> : formatDateTimeMinute(v) },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", width: 84, render: (name) => auditActorName(operatorDisplayName(name)) },
    { title: "配置项", key: "config_item", width: 120, render: (_v, row) => auditConfigName(configItemLabel(row.entity_type, row.entity_id, row.before, row.after)) },
    { title: "动作", dataIndex: "action", width: 180, className: "audit-nowrap", ellipsis: true,
      render: (_value, row) => <>
        <AuditAction action={row.action} mobile={mobile} label={withCode("audit_action_code", auditActionLabel(row), row.action)} />
        {mobile && summaryKey === "occurred_at" && isVisible("entity_id") && row.entity_id &&
          <span className="audit-summary-object">{objectName(row)}</span>}
      </> },
    { title: "对象类型", dataIndex: "entity_type", width: 180, className: "audit-nowrap", ellipsis: true, render: (v: string | null | undefined) => v ? withCode("audit_entity_code", entityTypeLabel(v), v) : "-" },
    { title: "对象编号", dataIndex: "entity_id", width: 180,
      render: (_, row) => {
        const id = row.entity_id ?? "";
        const name = objectName(row);
        if (!id || name === id || name.endsWith(` #${id}`)) return name;
        return <Popover trigger="click" title="完整对象编号" content={
          <Typography.Text className="audit-object-number" copyable={{ text: id, tooltips: ["复制编号", "已复制"] }}>{id}</Typography.Text>
        }>
          <button type="button" className="audit-object-link" aria-label={`查看完整编号 ${name}`}
            onClick={(event) => event.stopPropagation()}>{name}</button>
        </Popover>;
      },
    },
    {
      title: "原因",
      dataIndex: "reason",
      width: 165,
      ellipsis: true,
      render: (v: string | null, row) => {
        const fields = auditFundFields(row.before, row.after);
        if (fields.length) return <Popover trigger="click" placement="top" title="资金变动"
          content={<div className="audit-fund-details">
            {fields.map(field => <div key={field.key}>{field.label}　{field.value}</div>)}
            {v && <div>{auditReason(v)}</div>}
          </div>}>
          <button type="button" className="audit-object-link" onClick={event => event.stopPropagation()}>资金明细{v ? " · " + auditReason(v) : ""}</button>
        </Popover>;
        const refund = (row.after as { refund_amount?: string } | null)?.refund_amount;
        if (["INSTALLMENT_PAYMENT", "DEPOSIT_CREATE", "DEPOSIT_RELEASE", "DEPOSIT_LOSS"].includes(row.action ?? "")
          || (row.action === "INSTALLMENT_CANCEL" && Number(refund) > 0)) {
          const hint = "历史审计未记录关联流水和账户";
          return <Popover trigger="click" content={<div>{hint}{v && <div>{auditReason(v)}</div>}</div>}>
            <button type="button" className="audit-object-link" onClick={event => event.stopPropagation()}>历史关联缺失{v ? " · " + auditReason(v) : ""}</button>
          </Popover>;
        }
        const count = (row.after as { count?: unknown } | null)?.count;
        return display.get("audit_auto_count") === "1" && row.action === "REMINDER_AUTO_READ" && typeof count === "number"
          ? `自动已读 ${count} 条 · ${auditReason(v)}` : <AuditChange row={row} />;
      },
    },
    {
      title: "处理",
      key: "recovery",
      width: 88,
      render: (_v, row) => recoveryLink(row, { page, pageSize, configItem, entityType, entityId, action, actor, fromDate, toDate }),
    },
  ];
  return { columns: arrangeColumns(columns), summaryKey, day };
}
