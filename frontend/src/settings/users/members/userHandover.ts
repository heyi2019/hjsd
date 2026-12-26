import type { ManagedUser } from "@/shared/api/types/org";

interface Group {
  team_id: number | null;
  recipient_ids?: number[];
  active_order_count: number;
  revision: string;
}

export interface HandoverRequest {
  user: ManagedUser;
  groups: Group[];
}

export function handoverGroups(details?: Record<string, unknown>): Group[] | null {
  const groups = details?.handover_groups;
  if (!Array.isArray(groups) || !groups.length || !groups.every(group =>
    group && (group.team_id === null || Number.isInteger(group.team_id))
    && (group.recipient_ids === undefined || (Array.isArray(group.recipient_ids) && group.recipient_ids.every(Number.isInteger)))
    && typeof group.revision === "string" && group.revision.length > 0
    && Number.isInteger(group.active_order_count) && group.active_order_count > 0)) return null;
  return groups;
}
