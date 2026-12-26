import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { normalizeError } from "@/shared/api/client";
import { downloadBlob } from "@/shared/api/download";
import { installmentsApi, type InstallmentListParams } from "@/shared/api/installments.api";
import type { Installment } from "@/shared/api/types/installments";
import { today } from "@/shared/lib/format";
import { appMessage } from "@/shared/ui/appFeedback";
import type { ContractActionContext } from "../logic/contractSubmission";
import { useContractPaymentActions } from "./useContractPaymentActions";
import { useContractDispositionActions } from "./useContractDispositionActions";
import { useContractOperators } from "./useContractOperators";

/** 汇合分期写操作，导出沿用当前列表的筛选与排序。 */
export function useContractActions(params: ContractActionContext & {
  reloadOperators: () => Promise<void>;
  filters: InstallmentListParams;
  rows: Installment[];
}) {
  const { modal, load, reloadOperators, filters, rows } = params;
  const context = { modal, load };
  const payments = useContractPaymentActions(context, rows);
  const dispositions = useContractDispositionActions(context);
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

  return { ...payments, ...dispositions, ...operators, exporting, exportFile };
}
