import { installmentsApi } from "@/shared/api/installments.api";
import type { Installment } from "@/shared/api/types/installments";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";
import { proofImagesPayload } from "@/shared/lib/proofImages";
import { runContractAction, type ContractActionContext } from "./contractSubmission";
import { periodLabel } from "./schedule";

export function useContractPaymentActions(context: ContractActionContext, rows: Installment[]) {
  const {
    payTarget, setPayTarget, payForm,
    settleTarget, setSettleTarget, settleForm,
    waiveTarget, setWaiveTarget, waiveForm,
    extendTarget, setExtendTarget, extendForm,
  } = context.modal;
  const payDraft = useIdempotencyDraft();
  const settleDraft = useIdempotencyDraft();
  const waiveDraft = useIdempotencyDraft();
  const extendDraft = useIdempotencyDraft();

  const submitPay = async (values: Record<string, unknown>) => {
    if (!payTarget) return;
    await runContractAction(context, payTarget.inst_no, async (session) => {
      await installmentsApi.pay(payTarget.id, {
        expected_revision: payTarget.revision,
        ...proofImagesPayload(values),
        amount: values.amount as string,
        pool_id: Number(values.pool_id),
        paid_on: values.paid_on as string,
        period_no: values.period_no === undefined ? undefined : Number(values.period_no),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, payDraft.get(session).key);
      return {
        message: "收款已登记",
        onCurrent() {
          setPayTarget(null);
          payForm.resetFields();
        },
      };
    });
  };

  const submitSettleEarly = async (values: Record<string, unknown>) => {
    if (!settleTarget) return;
    await runContractAction(context, settleTarget.inst_no, async (session) => {
      const recovered = settleTarget.status === "DEFAULTED";
      await installmentsApi.settleEarly(settleTarget.id, {
        expected_revision: settleTarget.revision,
        ...(!recovered ? proofImagesPayload(values) : {}),
        paid_on: values.paid_on as string,
        ...(recovered ? { confirm_recovery: true } : { pool_id: Number(values.pool_id) }),
        note: values.note as string | undefined,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, settleDraft.get(session).key);
      return {
        message: recovered ? "已确认追偿结清" : "已提前结清，剩余应收一次性收清",
        onCurrent() {
          setSettleTarget(null);
          settleForm.resetFields();
        },
      };
    });
  };

  const submitWaive = async (values: Record<string, unknown>) => {
    if (!waiveTarget) return;
    const contract = rows.find((row) => row.id === waiveTarget.installment_id)?.inst_no ?? `合约 #${waiveTarget.installment_id}`;
    await runContractAction(context, `${contract} ${periodLabel(waiveTarget.period_no)}`, async (session) => {
      await installmentsApi.waiveSchedule(waiveTarget.installment_id, waiveTarget.period_no, {
        expected_revision: waiveTarget.contract_revision,
        amount: values.amount as string,
        waived_on: values.waived_on as string,
        reason: values.reason as string,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, waiveDraft.get(session).key);
      return {
        message: "期次减免已登记",
        onCurrent() {
          setWaiveTarget(null);
          waiveForm.resetFields();
        },
      };
    });
  };

  const submitExtend = async (values: Record<string, unknown>) => {
    if (!extendTarget) return;
    const contract = rows.find((row) => row.id === extendTarget.installment_id)?.inst_no ?? `合约 #${extendTarget.installment_id}`;
    await runContractAction(context, `${contract} ${periodLabel(extendTarget.period_no)}`, async (session) => {
      await installmentsApi.extendSchedule(extendTarget.installment_id, extendTarget.period_no, {
        expected_revision: extendTarget.contract_revision,
        new_due_on: values.new_due_on as string,
        reason: values.reason as string,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: formExtraOrUndefined(values.form_extra),
      }, extendDraft.get(session).key);
      return {
        message: "延期已登记",
        onCurrent() {
          setExtendTarget(null);
          extendForm.resetFields();
        },
      };
    });
  };

  return { submitPay, submitSettleEarly, submitWaive, submitExtend };
}
