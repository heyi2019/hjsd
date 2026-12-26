import { periodLabel } from "./schedule";
/** 分期合约的写操作与导出。 */
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { appMessage } from "../../../shared/ui/appFeedback";
import { installmentsApi, type InstallmentListParams } from "../../../shared/api/installments.api";
import type { Installment } from "../../../shared/api/types/installments";
import { normalizeError, type NormalizedError } from "../../../shared/api/client";
import { downloadBlob } from "../../../shared/api/download";
import { today } from "../../../shared/lib/format";
import { cancelRefundSuccess } from "@/business/shared/cancellation/cancellationCopy";
import { proofImagesPayload } from "@/shared/lib/proofImages";
import { compareMoney } from "@/shared/lib/money";
import { formExtraOrUndefined } from "../../../shared/lib/formExtra";
import type { useContractModalState } from "./useContractModalState";

export function useContractActions(params: {
  modal: ReturnType<typeof useContractModalState>;
  load: () => Promise<void>;
  setExporting: Dispatch<SetStateAction<boolean>>;
  filters: InstallmentListParams;
  rows: Installment[];
}) {
  const { modal, load, setExporting, filters, rows } = params;
  const [recoveryReceipt, setRecoveryReceipt] = useState<{ contractId: number; contractNo: string; orderId: number } | null>(null);
  const payDraft = useIdempotencyDraft();
  const cancelDraft = useIdempotencyDraft();
  const settleDraft = useIdempotencyDraft();
  const recoverDraft = useIdempotencyDraft();
  const waiveDraft = useIdempotencyDraft();
  const extendDraft = useIdempotencyDraft();
  const deliverDraft = useIdempotencyDraft();
  const pendingOperatorRef = useRef(new Set<string>());
  const exportingRef = useRef(false);
  const [pendingOperators, setPendingOperators] = useState<Set<string>>(new Set());
  const [operatorErrors, setOperatorErrors] = useState<Record<string, NormalizedError | null>>({});
  const operatorKey = (installmentId: number, operationKey: string) => JSON.stringify([installmentId, operationKey]);
  const {
    payTarget, deliverTarget, recoverTarget, cancelTarget, settleTarget, defaultTarget, waiveTarget, extendTarget,
    setPayTarget, setDeliverTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget, setWaiveTarget, setExtendTarget,
    payForm, deliverForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm,
    write, actionSession,
  } = modal;

  const runAction = async (target: string, action: (isCurrent: () => boolean, success: (message: string) => void) => Promise<void>) => {
    const session = actionSession.current();
    const isCurrent = () => actionSession.isCurrent(session);
    const success = (message: string) => appMessage.success(isCurrent() ? message : `${target}：${message}`);
    await write.run(async () => {
      try {
        await action(isCurrent, success);
      } catch (error) {
        if (isCurrent()) throw error;
        appMessage.error(`${target}：${normalizeError(error).message}`);
      }
    });
  };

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

  const submitPay = async (values: Record<string, unknown>) => {
    if (!payTarget) return;
    await runAction(payTarget.inst_no, async (isCurrent, success) => {
        await installmentsApi.pay(payTarget.id, {
          expected_revision: payTarget.revision,
          ...proofImagesPayload(values),
          amount: values.amount as string,
          pool_id: Number(values.pool_id),
          paid_on: values.paid_on as string,
          period_no: values.period_no === undefined ? undefined : Number(values.period_no),
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, payDraft.get(actionSession.current()).key);
        success("收款已登记");
        if (isCurrent()) {
          setPayTarget(null);
          payForm.resetFields();
        }
        await load();
    });
  };

  const submitDeliver = async (values: Record<string, unknown>) => {
    if (!deliverTarget) return;
    await runAction(deliverTarget.inst_no, async (isCurrent, success) => {
        await installmentsApi.deliver(deliverTarget.id, {
          expected_revision: deliverTarget.revision,
          delivered_on: values.delivered_on as string,
          note: values.delivery_note as string | undefined,
          proof_files: values.proof_files as string[] | undefined,
          bound_phone: values.bound_phone ? String(values.bound_phone) : undefined,
          bound_phone_owner: values.bound_phone_owner ? String(values.bound_phone_owner) : undefined,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, deliverDraft.get(actionSession.current()).key);
        success("已完成交付，不新增现金流");
        if (isCurrent()) {
          setDeliverTarget(null);
          deliverForm.resetFields();
        }
        await load();
    });
  };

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

  const submitRecover = async (values: Record<string, unknown>) => {
    if (!recoverTarget) return;
    await runAction(recoverTarget.inst_no, async (isCurrent, success) => {
        const disposition = await installmentsApi.recover(recoverTarget.id, {
          expected_revision: recoverTarget.revision,
          recovery_cost: String(values.recovery_cost),
          occurred_on: values.occurred_on as string,
          note: String(values.note ?? "").trim(),
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, recoverDraft.get(actionSession.current()).key);
        success("逾期账号已登记回收");
        if (isCurrent()) {
          const orderId = disposition?.related_order_id;
          setRecoveryReceipt(orderId && Number.isSafeInteger(orderId) && orderId > 0
            ? { contractId: recoverTarget.id, contractNo: recoverTarget.inst_no, orderId } : null);
          setRecoverTarget(null);
          recoverForm.resetFields();
        }
        await load();
    });
  };

  const submitCancel = async (values: Record<string, unknown>) => {
    if (!cancelTarget) return;
    await runAction(cancelTarget.inst_no, async (isCurrent, success) => {
        const result = await installmentsApi.cancel(cancelTarget.id, {
          expected_revision: cancelTarget.revision,
          ...(compareMoney(String(values.refund_amount ?? ""), "0") === 1
            ? { refund_pool_id: values.refund_pool_id as number, ...proofImagesPayload(values) } : {}),
          cancelled_on: values.cancelled_on as string,
          reason: values.reason as string,
          refund_amount: values.refund_amount as string,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, cancelDraft.get(actionSession.current()).key);
        success(cancelRefundSuccess(result.refund_amount, result.account_status));
        if (isCurrent()) {
          setCancelTarget(null);
          cancelForm.resetFields();
        }
        await load();
    });
  };

  const submitSettleEarly = async (values: Record<string, unknown>) => {
    if (!settleTarget) return;
    await runAction(settleTarget.inst_no, async (isCurrent, success) => {
        const recovered = settleTarget.status === "DEFAULTED";
        await installmentsApi.settleEarly(settleTarget.id, {
          expected_revision: settleTarget.revision,
          ...(!recovered ? proofImagesPayload(values) : {}),
          paid_on: values.paid_on as string,
          ...(recovered ? { confirm_recovery: true } : { pool_id: Number(values.pool_id) }),
          note: values.note as string | undefined,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, settleDraft.get(actionSession.current()).key);
        success(recovered ? "已确认追偿结清" : "已提前结清，剩余应收一次性收清");
        if (isCurrent()) {
          setSettleTarget(null);
          settleForm.resetFields();
        }
        await load();
    });
  };

  const submitDefault = async (values: Record<string, unknown>) => {
    if (!defaultTarget) return;
    await runAction(defaultTarget.inst_no, async (isCurrent, success) => {
        await installmentsApi.markDefault(defaultTarget.id, {
          expected_revision: defaultTarget.revision,
          reason: values.reason as string,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        });
        success("合约状态已更新为“已违约”");
        if (isCurrent()) {
          setDefaultTarget(null);
          defaultForm.resetFields();
        }
        await load();
    });
  };

  const submitWaive = async (values: Record<string, unknown>) => {
    if (!waiveTarget) return;
    const contract = rows.find((row) => row.id === waiveTarget.installment_id)?.inst_no ?? `合约 #${waiveTarget.installment_id}`;
    await runAction(`${contract} ${periodLabel(waiveTarget.period_no)}`, async (isCurrent, success) => {
        await installmentsApi.waiveSchedule(waiveTarget.installment_id, waiveTarget.period_no, {
          expected_revision: waiveTarget.contract_revision,
          amount: values.amount as string,
          waived_on: values.waived_on as string,
          reason: values.reason as string,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, waiveDraft.get(actionSession.current()).key);
        success("期次减免已登记");
        if (isCurrent()) {
          setWaiveTarget(null);
          waiveForm.resetFields();
        }
        await load();
    });
  };

  const submitExtend = async (values: Record<string, unknown>) => {
    if (!extendTarget) return;
    const contract = rows.find((row) => row.id === extendTarget.installment_id)?.inst_no ?? `合约 #${extendTarget.installment_id}`;
    await runAction(`${contract} ${periodLabel(extendTarget.period_no)}`, async (isCurrent, success) => {
        await installmentsApi.extendSchedule(extendTarget.installment_id, extendTarget.period_no, {
          expected_revision: extendTarget.contract_revision,
          new_due_on: values.new_due_on as string,
          reason: values.reason as string,
          operator_user_ids: values.operator_user_ids as number[] | undefined,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, extendDraft.get(actionSession.current()).key);
        success("延期已登记");
        if (isCurrent()) {
          setExtendTarget(null);
          extendForm.resetFields();
        }
        await load();
    });
  };

  const updateOperationOperators = async (installmentId: number, operationKey: string, operatorUserIds: number[], original: number[]) => {
    const key = operatorKey(installmentId, operationKey);
    if (pendingOperatorRef.current.has(key)) return;
    pendingOperatorRef.current.add(key);
    setOperatorErrors((current) => ({ ...current, [key]: null }));
    setPendingOperators(new Set(pendingOperatorRef.current));
    try {
      await installmentsApi.updateOperationOperators(installmentId, operationKey, operatorUserIds, original);
      appMessage.success("操作人已更新");
      await load();
    } catch (err) {
      setOperatorErrors((current) => ({ ...current, [key]: normalizeError(err) }));
    } finally {
      pendingOperatorRef.current.delete(key);
      setPendingOperators(new Set(pendingOperatorRef.current));
    }
  };

  return {
    recoveryReceipt, setRecoveryReceipt, exportCsv,
    submitPay,
    submitDeliver,
    openDeliver,
    submitRecover,
    submitCancel,
    submitSettleEarly,
    submitDefault,
    submitWaive,
    submitExtend,
    updateOperationOperators,
    operatorError: (installmentId: number, operation: string) => operatorErrors[operatorKey(installmentId, operation)],
    isOperatorUpdating: (installmentId: number, operationKey: string) => pendingOperators.has(operatorKey(installmentId, operationKey)),
  };
}
