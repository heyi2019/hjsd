import { Form } from "antd";
import { useState } from "react";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { appMessage } from "../../shared/ui/appFeedback";
import { depositsApi, type DepositCounterpartyInput } from "../../shared/api/deposits.api";
import { normalizeError } from "../../shared/api/client";
import type { useParticipantChoice } from "../../shared/forms/ParticipantChoice";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import type { Deposit } from "../../shared/api/types/finance";
import { today } from "../../shared/lib/format";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { mergeFormExtra } from "../../shared/lib/formExtra";

interface DepositActionsDeps {
  load: () => Promise<void>;
  write: ReturnType<typeof useAsyncAction>;
}

/** 押金占用写路径：登记、编辑、删除、释放、损失和取消。 */
export function useDepositActions({ load, write }: DepositActionsDeps) {
  const createDraft = useIdempotencyDraft();
  const returnDraft = useIdempotencyDraft();
  const lossDraft = useIdempotencyDraft();
  const [depositOpen, setDepositOpen] = useState(false);
  const [depositEditTarget, setDepositEditTarget] = useState<Deposit | null>(null);
  const depositSession = useRequestSession(depositOpen ? depositEditTarget?.id ?? "create" : null);
  const [returnTarget, setReturnTarget] = useState<Deposit | null>(null);
  const [lossTarget, setLossTarget] = useState<Deposit | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Deposit | null>(null);
  const [depositForm] = Form.useForm();
  const [returnForm] = Form.useForm();
  const [lossForm] = Form.useForm();
  const [cancelForm] = Form.useForm();

  const openDepositCreate = () => {
    createDraft.reset();
    setDepositEditTarget(null);
    depositForm.resetFields();
    depositForm.setFieldsValue({ paid_on: today() });
    setDepositOpen(true);
  };

  const openDepositEdit = (target: Deposit) => {
    createDraft.reset();
    setDepositEditTarget(target);
    depositForm.resetFields();
    depositForm.setFieldsValue({
      pool_id: target.pool_id,
      ledger_type: target.ledger_type ?? "BUSINESS",
      amount: target.paid_amount,
      paid_on: target.paid_on,
      counterparty_id: target.counterparty_id ?? undefined,
      source_order_id: target.source_order_id ?? undefined,
      expected_release_on: target.expected_release_on ?? undefined,
      note: target.note ?? undefined,
      form_extra: target.form_extra ?? undefined,
      operator_user_ids: target.operation_operators?.find((item) => item.operation_key === "CREATE")?.operator_user_ids,
    });
    setDepositOpen(true);
  };

  const closeDeposit = () => {
    depositSession.invalidate();
    setDepositOpen(false);
    setDepositEditTarget(null);
    depositForm.resetFields();
  };

  const openReturn = (target: Deposit) => {
    returnDraft.reset();
    setReturnTarget(target);
    returnForm.setFieldsValue({ released_on: today() });
  };

  const openLoss = (target: Deposit) => {
    lossDraft.reset();
    setLossTarget(target);
    lossForm.setFieldsValue({ lost_on: today() });
  };

  const openCancel = (target: Deposit) => {
    setCancelTarget(target);
    cancelForm.setFieldsValue({ cancelled_on: today() });
  };

  const submitDeposit = async (values: Record<string, unknown>, choice: ReturnType<typeof useParticipantChoice>) => {
    if (choice.needsChoice) return;
    const editing = depositEditTarget;
    const token = depositSession.current();
    await write.run(async () => {
      const ledgerType = (values.ledger_type as string) || "BUSINESS";
      const formExtra = mergeFormExtra(values.form_extra, editing?.form_extra);
      const draft = values.counterparty_mode === "new" ? values.counterparty_input as DepositCounterpartyInput : undefined;
      const decision = choice.decision;
      const payload = {
        pool_id: Number(values.pool_id),
        amount: values.amount as string,
        paid_on: values.paid_on as string,
        ledger_type: ledgerType,
        ...(draft ? { counterparty_input: {
          display_name: draft.display_name.trim(), type: draft.type,
          ...(draft.extra_values && Object.keys(draft.extra_values).length ? { extra_values: draft.extra_values } : {}),
          ...(decision && decision.action !== "UPDATE" ? { resolution: decision } : {}),
        } } : { counterparty_id: values.counterparty_id as number | undefined }),
        // 工作室运营押金不属于订单，前端也剔除来源订单避免后端校验拦截。
        source_order_id: ledgerType === "STUDIO" ? undefined : values.source_order_id ? Number(values.source_order_id) : undefined,
        expected_release_on: values.expected_release_on as string | undefined,
        note: values.note as string,
        ...(Object.keys(formExtra).length || (editing && (editing.form_extra != null || values.form_extra != null))
          ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
      };
      try {
        if (editing && draft) await depositsApi.update(editing.id, payload, createDraft.get(token).key);
        else if (editing) await depositsApi.update(editing.id, payload);
        else await depositsApi.create(payload, createDraft.get(token).key);
      } catch (cause) {
        const error = normalizeError(cause);
        if (!depositSession.isCurrent(token)) {
          appMessage.error(error.message);
          return;
        }
        if (choice.handleError(error, draft)) return;
        throw cause;
      }
      appMessage.success(editing ? "押金占用已更新" : "押金占用已登记");
      if (depositSession.isCurrent(token)) closeDeposit();
      await load();
    });
  };

  const submitReturn = async (values: Record<string, unknown>) => {
    if (!returnTarget) return;
    const targetId = returnTarget.id;
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await depositsApi.release(targetId, {
        amount: values.amount as string,
        released_on: values.released_on as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
      }, returnDraft.get().key);
      appMessage.success("押金释放已登记");
      setReturnTarget(null);
      returnForm.resetFields();
      await load();
    });
  };

  const submitLoss = async (values: Record<string, unknown>) => {
    if (!lossTarget) return;
    const targetId = lossTarget.id;
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await depositsApi.loss(targetId, {
        amount: values.amount as string,
        lost_on: values.lost_on as string,
        category: values.category as string,
        reason: values.reason as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
      }, lossDraft.get().key);
      appMessage.success("押金损失已登记");
      setLossTarget(null);
      lossForm.resetFields();
      await load();
    });
  };

  const submitCancelDeposit = async (values: Record<string, unknown>) => {
    if (!cancelTarget) return;
    const targetId = cancelTarget.id;
    await write.run(async () => {
      const formExtra = mergeFormExtra(values.form_extra);
      await depositsApi.cancel(targetId, {
        cancelled_on: values.cancelled_on as string,
        reason: values.reason as string,
        ...(Object.keys(formExtra).length ? { form_extra: formExtra } : {}),
        operator_user_ids: values.operator_user_ids as number[] | undefined,
      });
      appMessage.success("押金已取消，已生成全额冲正流水");
      setCancelTarget(null);
      cancelForm.resetFields();
      await load();
    });
  };

  return {
    depositOpen,
    setDepositOpen,
    depositEditTarget,
    openDepositCreate,
    openDepositEdit,
    closeDeposit,
    openReturn,
    openLoss,
    openCancel,
    returnTarget,
    setReturnTarget,
    lossTarget,
    setLossTarget,
    cancelTarget,
    setCancelTarget,
    depositForm,
    returnForm,
    lossForm,
    cancelForm,
    submitDeposit,
    submitReturn,
    submitLoss,
    submitCancelDeposit,
  };
}
