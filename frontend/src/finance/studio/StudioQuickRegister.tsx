import { DetailLoading } from "@/shared/ui/PageLoading";
import { AccountBookOutlined } from "@ant-design/icons";
import { useEffect, useRef } from "react";
import dayjs from "dayjs";
import { poolsApi } from "../../shared/api/pools.api";
import { normalizeError } from "../../shared/api/client";
import { useReferenceList } from "../../shared/hooks/useReferenceList";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { STUDIO_EXPENSE_ITEM_SET, STUDIO_INCOME_ITEM_SET } from "../../shared/lib/labels";
import { today } from "../../shared/lib/format";
import { BusinessActionModal, ErrorBanner } from "../../shared/ui";
import { useStudioActions } from "./useStudioActions";
import { StudioRegisterModal } from "./StudioRegisterModal";

export function StudioQuickRegister({ onClose, onCreated, capital }: { capital?: "投资款" | "利润提取"; onClose: () => void; onCreated?: () => void | Promise<void> }) {
  const pools = useReferenceList("pools", poolsApi.list);
  const categories = useOptionSetResource(STUDIO_EXPENSE_ITEM_SET);
  const income = useOptionSetResource(STUDIO_INCOME_ITEM_SET);
  const actions = useStudioActions({
    pools: pools.items,
    onSaved: () => {
      try { return onCreated?.(); } finally { onClose(); }
    },
  });
  const started = useRef(false);
  const ready = pools.settled && !pools.loading && !pools.error && categories.options !== null && !categories.error && income.options !== null && !income.error;
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    actions.openRegister({ freshForm: true });
    if (capital === "投资款") actions.setRegisterDirection("IN");
  }, [ready, actions, capital]);
  if (!started.current) {
    return <BusinessActionModal open size="compact" title="工作室收支登记" desktopPresentation={{ icon: <AccountBookOutlined aria-hidden /> }} footer={null} onCancel={onClose}>
      {Boolean(pools.error) && <ErrorBanner error={normalizeError(pools.error)} onRetry={() => void pools.reload().catch(() => undefined)} />}
      {categories.error && <ErrorBanner error={categories.error} onRetry={categories.retry} />}
      {income.error && <ErrorBanner error={income.error} onRetry={income.retry} />}
      {!pools.error && !categories.error && !income.error && <DetailLoading message="正在加载登记资料…" />}
    </BusinessActionModal>;
  }
  return <StudioRegisterModal pools={pools.items} expenseItems={categories.options ?? []} incomeItems={income.options ?? []} actions={actions} onClose={onClose}
    capital={capital} initialValues={{ occurred_on: dayjs(today()), direction: capital === "投资款" ? "IN" : "OUT", pool_id: pools.items.find((pool) => pool.status === "ACTIVE" && pool.is_default)?.id,
      category: capital ?? categories.options?.find((item) => item.is_default && !item.disabled)?.value }} />;
}
