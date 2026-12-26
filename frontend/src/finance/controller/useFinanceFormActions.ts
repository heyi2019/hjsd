import { useEffect } from "react";
import type { Reconciliation } from "../../shared/api/types/finance";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useDepositActions } from "../deposits/useDepositActions";
import { useDepositSettlementActions } from "../deposits/useDepositSettlementActions";
import { useReconciliationActions } from "../reconciliation/useReconciliationActions";
import { useTransferActions } from "../transfers/useTransferActions";

interface FinanceFormActionsDeps {
  load: () => Promise<void>;
  reconciliations: Reconciliation[];
  write: ReturnType<typeof useAsyncAction>;
}

export function useFinanceFormActions({ load, reconciliations, write }: FinanceFormActionsDeps) {
  const deposit = useDepositActions({ load, write });
  const settlement = useDepositSettlementActions({ load, write });
  const reconciliation = useReconciliationActions({ load, reconciliations, write });
  const transfer = useTransferActions({ load, write });

  // 切换弹窗时清除上一次提交错误，当前弹窗内的失败提示保留到关闭。
  useEffect(() => {
    write.clearError();
  }, [
    deposit.depositOpen,
    transfer.transferOpen,
    reconciliation.reconciliationOpen,
    reconciliation.resolveTarget,
    settlement.returnTarget,
    settlement.lossTarget,
    write.clearError,
  ]);

  return { deposit, settlement, reconciliation, transfer };
}
