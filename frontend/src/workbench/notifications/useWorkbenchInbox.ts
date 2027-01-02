import { useEffect, useState } from "react";
import { notificationsApi, type TodoCounts } from "@/shared/api/notifications.api";
import { useSession } from "@/shared/state/session";
import { notificationCategories } from "./notificationCategories";
import { inboxSummaryHeadStart } from "../overview/summaryEntry";
import { useProofReminders } from "./useProofReminders";

export function useWorkbenchInbox(active: boolean, mobile: boolean, navigate: boolean) {
  const { can, dataOwnerKey, role, teamIds, ownerScope, permissions } = useSession();
  const access = JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort()]);
  const enabled = can("notification.read");
  const check = enabled && navigate && notificationCategories(can, mobile, role).canCheckProof;
  const [version, bump] = useState(0);
  const [messages, refreshMessages] = useState(0);
  const [tasks, refreshTasks] = useState(0);
  const [result, setResult] = useState<{ access: string; counts: TodoCounts }>();
  const proofs = useProofReminders(check && (active || mobile), access, false, mobile && !active, version);
  useEffect(() => {
    if (!enabled || !active) return;
    let current = true;
    const refresh = async () => {
      try {
        // 直达时给当期汇总让行，沿用收件箱的有界等待。离开或切换权限后取消排队读取。
        const wait = inboxSummaryHeadStart();
        if (wait) await wait;
        if (!current) return;
        const counts = await notificationsApi.todoCounts();
        if (current && counts && [counts.sale, counts.contract, counts.funds].every(v => Number.isSafeInteger(v) && v >= 0)) {
          setResult({ access, counts });
        }
      } catch {
        if (current) setResult(undefined);
      }
    };
    void refresh();
    return () => { current = false; };
  }, [access, active, enabled, version]);
  const counts = enabled && result?.access === access && (!check || proofs)
    ? { ...result.counts, funds: result.counts.funds + (proofs?.total ?? 0) } : undefined;
  const total = counts && counts.sale + counts.contract + counts.funds;
  const props = (todo: boolean) => ({
    counts, sharedProofs: { proofs }, refreshVersion: todo ? tasks : messages,
    onInboxChange(reason: "read" | "write" | "sync") {
      if (reason !== "read") bump(v => v + 1);
      (todo ? refreshMessages : refreshTasks)(v => v + 1);
    },
    onRevision: todo ? undefined : () => bump(v => v + 1),
  });
  return { counts, total, props };
}
