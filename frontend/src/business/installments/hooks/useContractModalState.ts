import { Form } from "antd";
import { useState } from "react";
import type { Installment, Schedule } from "@/shared/api/types/installments";
import type { NormalizedError } from "@/shared/api/client";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

type ModalSelection =
  | { action: "pay" | "deliver" | "recover" | "cancel" | "settle" | "default"; target: Installment }
  | { action: "waive" | "extend"; target: Schedule };

export type OpenContract = (selection: ModalSelection, initial?: Record<string, unknown>) => void;

/** 每次打开都挂载独立草稿，重试保留请求键，跨草稿仍按目标防重。 */
export function useContractModalState(selection: ModalSelection, active: boolean, close: () => void) {
  const [form] = Form.useForm();
  const [error, setError] = useState<NormalizedError | null>(null);
  // 重开同一目标也换会话，防止旧请求改写新表单。防重仍按操作和目标，跨会话生效。
  const requestDraft = useIdempotencyDraft();
  const actionSession = useRequestSession(active);
  const write = useKeyedAsyncAction("installment-action", JSON.stringify([selection.action, selection.target.id]));

  return {
    form, close, actionSession, requestDraft, write: { ...write, error }, setError,
    payTarget: selection.action === "pay" ? selection.target : null,
    deliverTarget: selection.action === "deliver" ? selection.target : null,
    recoverTarget: selection.action === "recover" ? selection.target : null,
    cancelTarget: selection.action === "cancel" ? selection.target : null,
    settleTarget: selection.action === "settle" ? selection.target : null,
    defaultTarget: selection.action === "default" ? selection.target : null,
    waiveTarget: selection.action === "waive" ? selection.target : null,
    extendTarget: selection.action === "extend" ? selection.target : null,
  };
}
