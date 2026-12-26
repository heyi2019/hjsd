import { useCallback, useState } from "react";
import { cancelRefundSuccess } from "@/business/shared/cancellation/cancellationCopy";
import { today } from "@/shared/lib/format";
import { compareMoney } from "@/shared/lib/money";
import { installmentsApi } from "@/shared/api/installments.api";
import type { Installment } from "@/shared/api/types/installments";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";
import { proofImagesPayload } from "@/shared/lib/proofImages";
import { runContractAction, type ContractActionContext } from "./contractSubmission";

export function useContractDispositionActions(context: ContractActionContext) {
  const {
    deliverTarget, setDeliverTarget, deliverForm,
    recoverTarget, setRecoverTarget, recoverForm,
    cancelTarget, setCancelTarget, cancelForm,
    defaultTarget, setDefaultTarget, defaultForm,
  } = context.modal;
  const [recoveryReceipt, setRecoveryReceipt] = useState<{ contractId: number; contractNo: string; orderId: number } | null>(null);
  const deliverDraft = useIdempotencyDraft();
  const recoverDraft = useIdempotencyDraft();
  const cancelDraft = useIdempotencyDraft();

  // 依赖均为稳定引用（useState setter / FormInstance），today() 为纯函数无需入依赖。
  // 稳定 openDeliver 后，下游 buildContractColumns 的 useMemo 才不会每次渲染失效。
  const openDeliver = useCallback((row: Installment) => {
    deliverForm.resetFields();
    setDeliverTarget(row);
    deliverForm.setFieldsValue({
      delivered_on: today(),
      bound_phone: row.order.bound_phone ?? undefined,
      bound_phone_owner: row.order.bound_phone_owner ?? undefined,
    });
  }, [deliverForm, setDeliverTarget]);

  const submitDeliver = async (values: Record<string, unknown>) => {
    if (!deliverTarget) return;
    await runContractAction(context, deliverTarget.inst_no, async (session) => {
      await installmentsApi.deliver(deliverTarget.id, {
        expected_revision: deliverTarget.revision,
        delivered_on: values.delivered_on as string,
        note: values.delivery_note as string | undefined,
        proof_files: values.proof_files as string[] | undefined,
        bound_phone: values.bound_phone ? String(values.bound_phone) : undefined,
        bound_phone_owner: values.bound_phone_owner ? String(values.bound_phone_owner) : undefined,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, deliverDraft.get(session).key);
      return {
        message: "已完成交付，不新增现金流",
        onCurrent() {
          setDeliverTarget(null);
          deliverForm.resetFields();
        },
      };
    });
  };

  const submitRecover = async (values: Record<string, unknown>) => {
    if (!recoverTarget) return;
    await runContractAction(context, recoverTarget.inst_no, async (session) => {
      const disposition = await installmentsApi.recover(recoverTarget.id, {
        expected_revision: recoverTarget.revision,
        recovery_cost: String(values.recovery_cost),
        occurred_on: values.occurred_on as string,
        note: String(values.note ?? "").trim(),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, recoverDraft.get(session).key);
      return {
        message: "逾期账号已登记回收",
        onCurrent() {
          const orderId = disposition?.related_order_id;
          setRecoveryReceipt(orderId && Number.isSafeInteger(orderId) && orderId > 0
            ? { contractId: recoverTarget.id, contractNo: recoverTarget.inst_no, orderId } : null);
          setRecoverTarget(null);
          recoverForm.resetFields();
        },
      };
    });
  };

  const submitCancel = async (values: Record<string, unknown>) => {
    if (!cancelTarget) return;
    await runContractAction(context, cancelTarget.inst_no, async (session) => {
      const result = await installmentsApi.cancel(cancelTarget.id, {
        expected_revision: cancelTarget.revision,
        ...(compareMoney(String(values.refund_amount ?? ""), "0") === 1
          ? { refund_pool_id: values.refund_pool_id as number, ...proofImagesPayload(values) } : {}),
        cancelled_on: values.cancelled_on as string,
        reason: values.reason as string,
        refund_amount: values.refund_amount as string,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, cancelDraft.get(session).key);
      return {
        message: cancelRefundSuccess(result.refund_amount, result.account_status),
        onCurrent() {
          setCancelTarget(null);
          cancelForm.resetFields();
        },
      };
    });
  };

  const submitDefault = async (values: Record<string, unknown>) => {
    if (!defaultTarget) return;
    await runContractAction(context, defaultTarget.inst_no, async () => {
      await installmentsApi.markDefault(defaultTarget.id, {
        expected_revision: defaultTarget.revision,
        reason: values.reason as string,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      });
      return {
        message: "合约状态已更新为“已违约”",
        onCurrent() {
          setDefaultTarget(null);
          defaultForm.resetFields();
        },
      };
    });
  };

  return {
    openDeliver, submitDeliver, submitRecover, submitCancel, submitDefault,
    recoveryReceipt, setRecoveryReceipt,
  };
}
