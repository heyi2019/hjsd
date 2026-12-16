import { Form } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Installment, Schedule } from "../../../shared/api/types/installments";
import { normalizeError, type NormalizedError } from "../../../shared/api/client";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";

/** 分期操作弹窗的目标、表单与异步会话。 */
export function useContractModalState(active: boolean) {
  const [payTarget, setPayTarget] = useState<Installment | null>(null);
  const [deliverTarget, setDeliverTarget] = useState<Installment | null>(null);
  const [recoverTarget, setRecoverTarget] = useState<Installment | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Installment | null>(null);
  const [settleTarget, setSettleTarget] = useState<Installment | null>(null);
  const [defaultTarget, setDefaultTarget] = useState<Installment | null>(null);
  const [waiveTarget, setWaiveTarget] = useState<Schedule | null>(null);
  const [extendTarget, setExtendTarget] = useState<Schedule | null>(null);
  const targetKey = JSON.stringify([
    active, payTarget?.id, deliverTarget?.id, recoverTarget?.id,
    cancelTarget?.id, settleTarget?.id, defaultTarget?.id, waiveTarget?.id, extendTarget?.id,
  ]);
  const actionSession = useRequestSession(targetKey);
  const keyedWrite = useKeyedAsyncAction("installment-action", targetKey);
  const [failure, setFailure] = useState<{ key: string; error: NormalizedError } | null>(null);
  const clearError = useCallback(() => setFailure(null), []);
  const write = {
    pending: keyedWrite.pending,
    error: failure?.key === targetKey ? failure.error : null,
    clearError,
    run: async (action: () => Promise<void>) => keyedWrite.run(async () => {
      clearError();
      try {
        await action();
      } catch (error) {
        setFailure({ key: targetKey, error: normalizeError(error) });
      }
    }),
  };

  // P2-274：各业务弹窗共享同一份 write.error，上一操作的失败提示会残留到其它弹窗。
  // 打开弹窗或切换目标时清空上一操作的错误。
  const prevTargetsRef = useRef<Record<string, unknown>>({});
  useEffect(() => {
    const targets: Record<string, unknown> = {
      payTarget, deliverTarget, recoverTarget,
      cancelTarget, settleTarget, defaultTarget, waiveTarget, extendTarget,
    };
    const openedNew = Object.keys(targets).some((k) => targets[k] && targets[k] !== prevTargetsRef.current[k]);
    if (openedNew) write.clearError();
    prevTargetsRef.current = targets;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payTarget, deliverTarget, recoverTarget, cancelTarget, settleTarget, defaultTarget, waiveTarget, extendTarget]);
  const [payForm] = Form.useForm();
  const [deliverForm] = Form.useForm();
  const [recoverForm] = Form.useForm();
  const [cancelForm] = Form.useForm();
  const [settleForm] = Form.useForm();
  const [defaultForm] = Form.useForm();
  const [waiveForm] = Form.useForm();
  const [extendForm] = Form.useForm();

  return {
    payTarget, deliverTarget, recoverTarget, cancelTarget, settleTarget, defaultTarget, waiveTarget, extendTarget,
    setPayTarget, setDeliverTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget, setWaiveTarget, setExtendTarget,
    payForm, deliverForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm,
    actionSession, write,
  };
}
