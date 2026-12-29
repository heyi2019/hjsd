import { useState } from "react";
import { depositsApi } from "../../shared/api/deposits.api";
import type { Deposit } from "../../shared/api/types/finance";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { mergeFormExtra } from "../../shared/lib/formExtra";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import { appMessage } from "../../shared/ui/appFeedback";
import { refreshAfterFinanceWrite } from "../shared/refreshAfterFinanceWrite";

/** 押金释放与损失登记，各自维护表单、目标和幂等草稿。 */
export function useDepositSettlementActions({ load, write }: {
  load: () => Promise<void>;
  write: ReturnType<typeof useAsyncAction>;
}) {
  const returnDraft = useIdempotencyDraft();
  const lossDraft = useIdempotencyDraft();
  const [returnTarget, setReturnTarget] = useState<Deposit | null>(null);
  const [lossTarget, setLossTarget] = useState<Deposit | null>(null);
  const submitReturnSession = useRequestSession(returnTarget?.id);
  const submitLossSession = useRequestSession(lossTarget?.id);

  const openReturn = (target: Deposit) => {
    returnDraft.reset();
    setReturnTarget(target);
  };

  const openLoss = (target: Deposit) => {
    lossDraft.reset();
    setLossTarget(target);
  };

  const submitReturn = async (values: Record<string, unknown>) => {
    if (!returnTarget) return;
    const targetId = returnTarget.id;
    const token = submitReturnSession.current();
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await depositsApi.release(targetId, {
        expected_revision: returnTarget.revision,
        amount: values.amount as string,
        released_on: values.released_on as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        ...proofImagesPayload(values),
      }, returnDraft.get().key);
      if (!submitReturnSession.isCurrent(token)) return;
      appMessage.success("押金释放已登记");
      setReturnTarget(null);
      await refreshAfterFinanceWrite(load, "押金已保存，但刷新失败，请手动刷新");
    });
  };

  const submitLoss = async (values: Record<string, unknown>) => {
    if (!lossTarget) return;
    const targetId = lossTarget.id;
    const token = submitLossSession.current();
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await depositsApi.loss(targetId, {
        expected_revision: lossTarget.revision,
        amount: values.amount as string,
        lost_on: values.lost_on as string,
        category: values.category as string,
        reason: values.reason as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        ...proofImagesPayload(values),
      }, lossDraft.get().key);
      if (!submitLossSession.isCurrent(token)) return;
      appMessage.success("押金损失已登记");
      setLossTarget(null);
      await refreshAfterFinanceWrite(load, "押金已保存，但刷新失败，请手动刷新");
    });
  };

  return {
    openReturn, openLoss, returnTarget, setReturnTarget, lossTarget, setLossTarget,
    submitReturn, submitLoss,
  };
}
