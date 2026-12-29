import { DetailLoading } from "@/shared/ui/PageLoading";
import { SafetyCertificateOutlined } from "@ant-design/icons";
import { useEffect, useRef } from "react";
import { poolsApi } from "../../shared/api/pools.api";
import { normalizeError } from "../../shared/api/client";
import { useReferenceList } from "../../shared/hooks/useReferenceList";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { BusinessActionModal, ErrorBanner } from "../../shared/ui";
import { useDepositActions } from "./useDepositActions";
import { DepositModal } from "./DepositModal";

export function DepositQuickRegister({ onClose, onCreated }: { onClose: () => void; onCreated?: () => void | Promise<void> }) {
  const pools = useReferenceList("pools", poolsApi.list);
  const employees = useEmployeeOptions();
  const write = useAsyncAction();
  const actions = useDepositActions({
    write,
    load: async () => {
      try { return onCreated?.(); } finally { onClose(); }
    },
  });
  const started = useRef(false);
  useEffect(() => {
    if (!pools.settled || pools.loading || pools.error || started.current) return;
    started.current = true;
    actions.openDepositCreate();
  }, [pools.settled, pools.loading, pools.error, actions]);
  if (!started.current) return <BusinessActionModal open size="compact" title="新增押金占用" desktopPresentation={{ icon: <SafetyCertificateOutlined aria-hidden /> }} footer={null} onCancel={onClose}>
    {Boolean(pools.error) ? <ErrorBanner error={normalizeError(pools.error)} onRetry={() => void pools.reload().catch(() => undefined)} /> : <DetailLoading message="正在加载资金账户…" />}
  </BusinessActionModal>;
  return <DepositModal ctrl={{ ...actions, write, pools: pools.items, fundsReady: !pools.loading && !pools.error,
    employees: employees.activeEmployees, employeesReady: employees.settled && !employees.loading && !employees.error,
    employeeError: employees.error, reloadEmployees: employees.reloadFresh,
    closeDeposit: () => { actions.closeDeposit(); onClose(); },
  }} />;
}
