import { Form } from "antd";
import { useState } from "react";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { appMessage } from "../../shared/ui/appFeedback";
import { depositsApi, type DepositCounterpartyInput, type DepositCustomerInput } from "../../shared/api/deposits.api";
import { normalizeError } from "../../shared/api/client";
import type { useParticipantChoice } from "../../shared/forms/ParticipantChoice";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import type { Deposit } from "../../shared/api/types/finance";
import { today } from "../../shared/lib/format";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { mergeFormExtra } from "../../shared/lib/formExtra";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import { refreshAfterFinanceWrite } from "../shared/refreshAfterFinanceWrite";

interface DepositActionsDeps {
  load: () => Promise<void>;
  write: ReturnType<typeof useAsyncAction>;
}

/** 押金占用写路径：登记和编辑。 */
export function useDepositActions({ load, write }: DepositActionsDeps) {
  const createDraft = useIdempotencyDraft();
  const [depositOpen, setDepositOpen] = useState(false);
  const [depositEditTarget, setDepositEditTarget] = useState<Deposit | null>(null);
  const depositSession = useRequestSession(depositOpen ? depositEditTarget?.id ?? "create" : null);
  const [depositForm] = Form.useForm();

  const openDepositCreate = (options?: { freshForm?: boolean }) => {
    createDraft.reset();
    setDepositEditTarget(null);
    if (!options?.freshForm) {
      depositForm.resetFields();
      depositForm.setFieldsValue({ paid_on: today() });
    }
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
      customer_id: target.customer_id ?? undefined,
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

  const submitDeposit = async (values: Record<string, unknown>, choice: ReturnType<typeof useParticipantChoice>, customerChoice: ReturnType<typeof useParticipantChoice>) => {
    if (choice.needsChoice || customerChoice.needsChoice) return;
    const editing = depositEditTarget;
    const token = depositSession.current();
    await write.run(async () => {
      const ledgerType = (values.ledger_type as string) || "BUSINESS";
      const formExtra = mergeFormExtra(values.form_extra, editing?.form_extra);
      const draft = values.counterparty_mode === "new" ? values.counterparty_input as DepositCounterpartyInput : undefined;
      const customerDraft = values.customer_mode === "new" ? values.customer_input as DepositCustomerInput : undefined;
      const decision = choice.decision;
      const payload = {
        ...(editing && { expected_revision: editing.revision }),
        pool_id: Number(values.pool_id),
        amount: values.amount as string,
        paid_on: values.paid_on as string,
        ledger_type: ledgerType,
        ...(customerDraft ? { customer_input: {
          display_name: customerDraft.display_name.trim(), source: customerDraft.source,
          ...(customerDraft.extra_values && Object.keys(customerDraft.extra_values).length ? { extra_values: customerDraft.extra_values } : {}),
          ...(customerChoice.decision && customerChoice.decision.action !== "UPDATE" ? { resolution: customerChoice.decision } : {}),
        } } : { customer_id: (values.customer_id as number | undefined) ?? null }),
        ...(draft ? { counterparty_input: {
          display_name: draft.display_name.trim(), type: draft.type, source: draft.source,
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
        ...(editing ? {} : proofImagesPayload(values)),
      };
      try {
        if (editing && (draft || customerDraft)) await depositsApi.update(editing.id, payload, createDraft.get(token).key);
        else if (editing) await depositsApi.update(editing.id, payload);
        else await depositsApi.create(payload, createDraft.get(token).key);
      } catch (cause) {
        const error = normalizeError(cause);
        if (!depositSession.isCurrent(token)) {
          appMessage.error(error.message);
          return;
        }
        if (error.details?.kind === "customer" && customerChoice.handleError(error, customerDraft)) return;
        if (error.details?.kind === "counterparty" && choice.handleError(error, draft)) return;
        throw cause;
      }
      const successMessage = editing ? "押金占用已更新" : "押金占用已登记";
      appMessage.success(depositSession.isCurrent(token) ? successMessage : `原押金：${successMessage}`);
      if (depositSession.isCurrent(token)) closeDeposit();
      await refreshAfterFinanceWrite(load, "押金已保存，但刷新失败，请手动刷新");
    });
  };

  return {
    depositOpen,
    depositEditTarget,
    openDepositCreate,
    openDepositEdit,
    closeDeposit,
    depositForm,
    submitDeposit,
  };
}
