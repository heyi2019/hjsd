import { useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { normalizeError } from "@/shared/api/client";
import { downloadBlob } from "@/shared/api/download";
import { installmentsApi, type InstallmentListParams } from "@/shared/api/installments.api";
import { today } from "@/shared/lib/format";
import { appMessage } from "@/shared/ui/appFeedback";
import { useContractOperators } from "./useContractOperators";

export type RecoveryReceipt = { contractId: number; contractNo: string; orderId: number };

export function useContractActions({ reloadOperators, filters }: {
  reloadOperators: () => Promise<void>;
  filters: InstallmentListParams;
}) {
  const [recoveryReceipt, setRecoveryReceipt] = useState<RecoveryReceipt | null>(null);
  const operators = useContractOperators(reloadOperators);
  const { run, pending: exporting } = useAsyncAction();

  const exportFile = (format: "csv" | "xlsx") => run(async () => {
    try {
      const data = await installmentsApi.exportFile({ ...filters, format });
      downloadBlob(data, `分期与回款-${today()}.${format}`);
    } catch (err) {
      appMessage.error(normalizeError(err).message);
    }
  });

  return { recoveryReceipt, setRecoveryReceipt, ...operators, exporting, exportFile };
}
