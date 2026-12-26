import { useSession } from "@/shared/state/session";
import { Link, useLocation } from "react-router-dom";
import { h5ParentState } from "@h5/shared/ui/h5NavigationState";
import { saveHistoryEntryState } from "@/shared/lib/historyEntryState";
import { recoveryTarget } from "./auditHelpers";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useState, type MouseEvent } from "react";
import type { AuditLogRow } from "../../shared/api/types/ops";

type AuditReturn = {
  owner: string; rowId: number; page: number; pageSize: number;
  configItem: string; entityType: string; entityId: string;
  action: string; actor: string; fromDate: string; toDate: string;
};

export function useAuditNavigation() {
  const location = useLocation();
  const { can, dataOwnerKey } = useSession();
  const [resume] = useState<AuditReturn | undefined>(() => {
    const saved = location.state?.auditReturn as AuditReturn | undefined;
    return saved?.owner === dataOwnerKey ? saved : undefined;
  });
  const mobile = useH5Viewport();
  function recoveryLink(row: AuditLogRow, filters: Omit<AuditReturn, "owner" | "rowId">) {
    const target = recoveryTarget(row);
    if (!target || (row.entity_type === "lead" && !can("lead.read"))
      || (row.entity_type === "counterparty" && !can("counterparty.read"))
      || (row.entity_type === "deposit" && !can("deposit.read") && !can("deposit.read.studio"))
      || (row.entity_type === "reconciliation" && !can("reconciliation.read"))
      || (row.entity_type === "transfer" && !can("cashflow.read"))) return <span>—</span>;
    const onFollow = (event: MouseEvent<HTMLAnchorElement>) => {
      if (!mobile || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const auditReturn: AuditReturn = { owner: dataOwnerKey, rowId: row.id, ...filters };
      saveHistoryEntryState({ auditReturn });
    };
    if (["lead", "counterparty", "deposit", "reconciliation", "transfer"].includes(row.entity_type ?? "")) {
      return <Link to={target.href.slice(2)} state={h5ParentState(location.pathname, location.search)}
        title="查看原记录" onClick={onFollow}>{target.label}</Link>;
    }
    return <a href={target.href} title="跳转到业务页处理（审计记录只读）" onClick={onFollow}>{target.label}</a>;
  }
  return { resume, mobile, recoveryLink };
}

export type AuditNavigation = ReturnType<typeof useAuditNavigation>;
