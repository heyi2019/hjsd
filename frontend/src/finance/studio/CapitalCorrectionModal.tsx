import { DetailLoading } from "@/shared/ui/PageLoading";
import { useEffect, useRef } from "react";
import { normalizeError } from "@/shared/api/client";
import { poolsApi } from "@/shared/api/pools.api";
import type { Cashflow } from "@/shared/api/types/finance";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { BusinessActionModal, ErrorBanner } from "@/shared/ui";
import { StudioDeleteModal } from "./StudioDeleteModal";
import { StudioRegisterModal } from "./StudioRegisterModal";
import { useStudioActions } from "./useStudioActions";
import { useStudioDeleteActions } from "./useStudioDeleteActions";

/** 投资明细沿用工作室原流水的版本检查、删除确认和凭证保留规则。 */
export function CapitalCorrectionModal({ row, mode, onClose, onChanged }: {
  row: Cashflow; mode: "edit" | "delete"; onClose: () => void; onChanged: () => void;
}) {
  const pools = useReferenceList("pools", poolsApi.list);
  const ready = pools.settled && !pools.loading && !pools.error;
  const actions = useStudioActions({ pools: pools.items, fundsReady: ready, onSaved: onChanged });
  const deletion = useStudioDeleteActions({ write: actions.write, refreshAfterWrite: onChanged });
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    if (mode === "delete") deletion.openDelete(row);
    else actions.openEdit(row);
  }, [ready, mode, row, actions, deletion]);
  if (!started.current) return <BusinessActionModal open title={row.category} onCancel={onClose} footer={null} size="compact">
    {pools.error ? <ErrorBanner error={normalizeError(pools.error)} onRetry={() => void pools.reload().catch(() => undefined)} />
      : <DetailLoading message="正在读取资金账户…" />}
  </BusinessActionModal>;
  if (mode === "delete") return <StudioDeleteModal pools={pools.items} write={actions.write}
    actions={{ ...deletion, closeDelete: () => { if (!actions.write.isPending()) onClose(); } }} />;
  return <StudioRegisterModal pools={pools.items} expenseItems={[]} incomeItems={[]} actions={actions}
    fundsReady={ready} onClose={onClose} capital={row.category === "投资款" ? "投资款" : "利润提取"} />;
}
