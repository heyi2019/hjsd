import { useFileExport } from "@/shared/hooks/useFileExport";
import { useState } from "react";
import { installmentsApi, type InstallmentListParams } from "@/shared/api/installments.api";
import { today } from "@/shared/lib/format";
import { useContractOperators } from "./useContractOperators";

export type RecoveryReceipt = { contractId: number; contractNo: string; orderId: number };

export function useContractActions({ reloadOperators, filters }: {
  reloadOperators: () => Promise<void>;
  filters: InstallmentListParams;
}) {
  const [recoveryReceipt, setRecoveryReceipt] = useState<RecoveryReceipt | null>(null);
  const operators = useContractOperators(reloadOperators);
  const { downloadExport, exporting } = useFileExport();

  const exportFile = (format: "csv" | "xlsx") => downloadExport(
    () => installmentsApi.exportFile({ ...filters, format }),
    () => `分期与回款-${today()}.${format}`,
  );

  return { recoveryReceipt, setRecoveryReceipt, ...operators, exporting, exportFile };
}
