import { useRef, type Dispatch, type SetStateAction } from "react";
import { normalizeError } from "@/shared/api/client";
import { downloadBlob } from "@/shared/api/download";
import { installmentsApi, type InstallmentListParams } from "@/shared/api/installments.api";
import type { Installment } from "@/shared/api/types/installments";
import { today } from "@/shared/lib/format";
import { appMessage } from "@/shared/ui/appFeedback";
import type { ContractActionContext } from "./contractSubmission";
import { useContractPaymentActions } from "./useContractPaymentActions";
import { useContractDispositionActions } from "./useContractDispositionActions";
import { useContractOperators } from "./useContractOperators";

/** 汇合分期写操作，导出沿用当前列表的筛选与排序。 */
export function useContractActions(params: ContractActionContext & {
  setExporting: Dispatch<SetStateAction<boolean>>;
  filters: InstallmentListParams;
  rows: Installment[];
}) {
  const { modal, load, setExporting, filters, rows } = params;
  const context = { modal, load };
  const payments = useContractPaymentActions(context, rows);
  const dispositions = useContractDispositionActions(context);
  const operators = useContractOperators(load);
  const exportingRef = useRef(false);

  const exportCsv = async (format: "csv" | "xlsx" = "csv") => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const data = format === "xlsx" ? await installmentsApi.exportXlsx(filters) : await installmentsApi.exportCsv(filters);
      downloadBlob(data, `分期与回款-${today()}.${format}`);
    } catch (err) {
      appMessage.error(normalizeError(err).message);
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  return { ...payments, ...dispositions, ...operators, exportCsv };
}
