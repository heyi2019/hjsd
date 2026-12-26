import { Form } from "antd";
import { useCallback, useMemo, useState } from "react";
import type { Installment, Schedule } from "@/shared/api/types/installments";
import type { NormalizedError } from "@/shared/api/client";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

type ModalSelection =
  | { action: "pay" | "deliver" | "recover" | "cancel" | "settle" | "default"; target: Installment }
  | { action: "waive" | "extend"; target: Schedule };

/** 保留各自的表单实例，同一时刻只允许一份操作草稿占用弹窗。 */
export function useContractModalState(active: boolean) {
  const [pay] = Form.useForm();
  const [deliver] = Form.useForm();
  const [recover] = Form.useForm();
  const [cancel] = Form.useForm();
  const [settle] = Form.useForm();
  const [defaultForm] = Form.useForm();
  const [waive] = Form.useForm();
  const [extend] = Form.useForm();
  const forms = useMemo(() => ({ pay, deliver, recover, cancel, settle, default: defaultForm, waive, extend }),
    [pay, deliver, recover, cancel, settle, defaultForm, waive, extend]);
  const [{ selection, draft }, setModal] = useState<{ selection: ModalSelection | null; draft: number }>({
    selection: null, draft: 0,
  });
  const [error, setError] = useState<NormalizedError | null>(null);
  // 重开同一目标也换会话，防止旧请求改写新表单。防重仍按操作和目标，跨会话生效。
  const requestDraft = useIdempotencyDraft();
  const actionSession = useRequestSession(active && selection ? draft : null);
  const write = useKeyedAsyncAction("installment-action", JSON.stringify([selection?.action, selection?.target.id]));

  const open = useCallback((next: ModalSelection, initial?: Record<string, unknown>) => {
    const form = forms[next.action];
    form.resetFields();
    if (initial) form.setFieldsValue(initial);
    setError(null);
    setModal(current => ({ selection: next, draft: current.draft + 1 }));
  }, [forms]);
  const close = () => {
    if (selection) forms[selection.action].resetFields();
    setModal(current => ({ ...current, selection: null }));
    setError(null);
  };

  return {
    forms, open, close, actionSession, requestDraft, write: { ...write, error, draft }, setError,
    payTarget: selection?.action === "pay" ? selection.target : null,
    deliverTarget: selection?.action === "deliver" ? selection.target : null,
    recoverTarget: selection?.action === "recover" ? selection.target : null,
    cancelTarget: selection?.action === "cancel" ? selection.target : null,
    settleTarget: selection?.action === "settle" ? selection.target : null,
    defaultTarget: selection?.action === "default" ? selection.target : null,
    waiveTarget: selection?.action === "waive" ? selection.target : null,
    extendTarget: selection?.action === "extend" ? selection.target : null,
  };
}
