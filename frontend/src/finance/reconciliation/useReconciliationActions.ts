import { Form } from "antd";
import { useState } from "react";
import { appMessage } from "../../shared/ui/appFeedback";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import { normalizeError } from "../../shared/api/client";
import type { Reconciliation } from "../../shared/api/types/finance";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { refreshAfterFinanceWrite } from "../shared/refreshAfterFinanceWrite";
import { mergeFormExtra } from "../../shared/lib/formExtra";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import { today } from "../../shared/lib/format";

interface ReconciliationActionsDeps {
  load: () => Promise<void>;
  reconciliations: Reconciliation[];
  write: ReturnType<typeof useAsyncAction>;
}

/** 资金对账写路径：创建对账记录与核销差异。 */
export function useReconciliationActions({ load, reconciliations, write }: ReconciliationActionsDeps) {
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<Reconciliation | null>(null);
  const [reconciliationForm] = Form.useForm();
  const [resolveForm] = Form.useForm();
  const submitReconciliationSession = useRequestSession(reconciliationOpen);
  const resolveReconciliationSession = useRequestSession(resolveTarget?.id);

  const openReconciliation = () => {
    reconciliationForm.setFieldsValue({ reconciled_on: today() });
    setReconciliationOpen(true);
  };

  const existingReconciliation = (poolId?: number, date?: string) =>
    reconciliations.find(row => row.pool_id === poolId && row.reconciled_on === date);

  const submitReconciliation = async (values: Record<string, unknown>, onReasonError: (balanceChanged: boolean) => void) => {
    const poolId = Number(values.pool_id);
    const reconciledOn = values.reconciled_on as string;
    if (existingReconciliation(poolId, reconciledOn)) return;

    const token = submitReconciliationSession.current();
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      const result = await reconciliationsApi.create({
        pool_id: poolId,
        reconciled_on: reconciledOn,
        statement_balance: values.statement_balance as string,
        expected_system_balance: values.expected_system_balance,
        ...(values.adjust_balance === true ? { adjust_balance: true } : {}),
        reason: values.reason as string,
        note: values.note as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        ...proofImagesPayload(values),
      }).catch((error: unknown) => {
        const { code, details } = normalizeError(error);
        if (submitReconciliationSession.isCurrent(token) && code === "VALIDATION_ERROR"
            && (details?.field === "reason" || details?.field === "expected_system_balance")) {
          onReasonError(details.field === "expected_system_balance");
        }
        throw error;
      });
      if (!submitReconciliationSession.isCurrent(token)) return;
      appMessage.success(result.adjust_balance ? "资金账户余额已校准" : result.auto_matched ? "资金账户余额已对平" : "对账记录已提交");
      setReconciliationOpen(false);
      reconciliationForm.resetFields();
      await refreshAfterFinanceWrite(load);
    });
  };

  const resolveReconciliation = async (values: Record<string, unknown>) => {
    if (!resolveTarget) return;
    const targetId = resolveTarget.id;
    const token = resolveReconciliationSession.current();
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await reconciliationsApi.resolve(targetId, values.reason as string, values.operator_user_ids as number[] | undefined,
        Object.keys(formExtra).length ? formExtra : undefined);
      if (!resolveReconciliationSession.isCurrent(token)) return;
      appMessage.success("对账差异已核销");
      setResolveTarget(null);
      resolveForm.resetFields();
      await refreshAfterFinanceWrite(load);
    });
  };

  return {
    reconciliationOpen,
    openReconciliation,
    setReconciliationOpen,
    resolveTarget,
    setResolveTarget,
    reconciliationForm,
    existingReconciliation,
    resolveForm,
    submitReconciliation,
    resolveReconciliation,
  };
}
