import { leadsApi } from "@/shared/api/leads.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { appMessage } from "@/shared/ui/appFeedback";
import { useState } from "react";
import type { Lead } from "../../shared/api/types/customers";
import { PermissionButton } from "../../shared/ui";

export function useLeadAssignment(rows: Lead[], loading: boolean, h5DetailId: boolean, load: () => Promise<unknown>) {
  const [scheduleOnly, setScheduleOnly] = useState(false);
  const [followup, setFollowup] = useState<Lead | null>(null);
  const [detailRevision, setDetailRevision] = useState(0);
  const claim = useAsyncAction();
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const claimButton = (row: Lead) => row.status === "OPEN" && row.followup_user_id == null &&
    <PermissionButton permission="lead.update" size="small" className="lead-followup-action"
      loading={claim.pending && claimingId === row.id} disabled={loading || claim.pending} onClick={() => void claim.run(async () => {
        setClaimingId(row.id);
        try {
          if (!row.revision) throw new Error("需求资料版本缺失，请刷新后重新核对");
          await leadsApi.claim(row.id, row.revision);
          appMessage.success("已认领，可在我的待办中查看");
        } finally {
          await load();
          setDetailRevision(value => value + 1);
          setClaimingId(null);
        }
      })}>我来跟进</PermissionButton>;
  const openFollowup = (row: Lead, schedule = false) => { setScheduleOnly(schedule); setFollowup(row); };
  const scheduleButton = (row: Lead) => row.status === "OPEN" && !row.next_followup_date
    && row.followup_user_id != null && (!h5DetailId || rows.some(item => item.id === row.id && item.followup_user_id === row.followup_user_id))
    && <PermissionButton permission="lead.update" size="small" className="lead-followup-action"
      disabled={loading} onClick={() => openFollowup(row, true)}>约日期</PermissionButton>;
  return {
    scheduleOnly, followup, setFollowup, detailRevision, setDetailRevision, claim, claimButton,
    openFollowup, scheduleButton
  };
}
