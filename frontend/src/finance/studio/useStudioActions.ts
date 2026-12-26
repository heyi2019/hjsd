import { Form } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useState } from "react";
import { appMessage } from "../../shared/ui/appFeedback";
import { captureApiSession } from "../../shared/api/client";
import { cashflowsApi } from "../../shared/api/cashflows.api";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { today } from "../../shared/lib/format";
import { formExtraOrUndefined, mergeFormExtra } from "../../shared/lib/formExtra";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";

function dateText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof (value as { format?: unknown }).format === "function") {
    return (value as Dayjs).format("YYYY-MM-DD");
  }
  return "";
}

export function useStudioActions({ pools, fundsReady, refreshLedger, refreshFunds, onSaved }: {
  pools: Pool[];
  fundsReady?: boolean;
  refreshLedger?: () => Promise<void>;
  refreshFunds?: () => Promise<void>;
  onSaved?: () => void | Promise<void>;
}) {
  const [registerOpen, setRegisterOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Cashflow | null>(null);
  const [registerDirection, setRegisterDirection] = useState<string>("OUT");
  const [registerForm] = Form.useForm();
  const mounted = useMountedRef();
  const write = useAsyncAction();
  const idempotency = useIdempotencyDraft();
  const refreshAfterWrite = (message: string) => {
    void Promise.all([
      Promise.resolve().then(() => mounted.current ? refreshLedger?.() : undefined),
      Promise.resolve().then(() => mounted.current ? refreshFunds?.() : undefined),
    ]).catch(() => { if (mounted.current) appMessage.warning(message); });
  };

  const submitRegister = async (values: Record<string, unknown>) => {
    if (!mounted.current || fundsReady === false) return;
    if (!pools.some((pool) => pool.id === Number(values.pool_id) && pool.status === "ACTIVE")) {
      registerForm.setFields([{ name: "pool_id", errors: ["资金账户已不可用，请重新选择"] }]);
      return;
    }
    const direction = values.direction;
    const editing = editTarget;
    const isCurrent = captureApiSession();
    await write.run(async () => {
      if (direction !== "IN" && direction !== "OUT") throw new Error("请选择有效的资金流向");
      const payload = {
        pool_id: Number(values.pool_id),
        occurred_on: dateText(values.occurred_on),
        direction,
        ledger_type: "STUDIO",
        accounting_attribute: direction === "OUT" ? "OPERATING_EXPENSE" : "SELF_REVENUE",
        category: values.category as string,
        amount: values.amount as string,
        note: "note" in values ? (values.note as string) || null : editing?.note ?? null,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: editing
          ? mergeFormExtra(values.form_extra, editing.form_extra)
          : formExtraOrUndefined(values.form_extra),
        ...(editing ? {} : proofImagesPayload(values)),
      };
      if (editing) {
        await cashflowsApi.update(editing.id, { ...payload, expected_revision: editing.revision });
      } else {
        await cashflowsApi.create(payload, idempotency.get().key);
      }
      if (!mounted.current || !isCurrent()) return;
      appMessage.success(editing ? "工作室收支已更新" : direction === "OUT" ? "支出已登记" : "收入已登记");
      setRegisterOpen(false);
      setEditTarget(null);
      registerForm.resetFields();
      refreshAfterWrite("工作室收支已保存，但刷新失败，请手动刷新");
      // 快捷登记完成后会关闭弹窗，同一登录会话仍需收到后续处理失败提示。
      const warnAfterSave = () => { if (isCurrent()) appMessage.warning("工作室收支已保存，但后续处理失败，请手动刷新"); };
      try {
        const result = onSaved?.();
        if (result) void Promise.resolve(result).catch(warnAfterSave);
      } catch {
        warnAfterSave();
      }
    });
  };

  const openRegister = (options?: { freshForm?: boolean }) => {
    idempotency.reset();
    write.clearError();
    setEditTarget(null);
    if (!options?.freshForm) {
      registerForm.resetFields();
      registerForm.setFieldsValue({ occurred_on: dayjs(today()), direction: "OUT", pool_id: pools.find((pool) => pool.status === "ACTIVE" && pool.is_default)?.id });
    }
    setRegisterDirection("OUT");
    setRegisterOpen(true);
  };

  const openEdit = (row: Cashflow) => {
    idempotency.reset();
    write.clearError();
    setEditTarget(row);
    setRegisterDirection(row.direction === "IN" ? "IN" : "OUT");
    registerForm.resetFields();
    registerForm.setFieldsValue({
      pool_id: row.pool_id,
      occurred_on: dayjs(row.occurred_on),
      direction: row.direction,
      category: row.category,
      amount: row.amount,
      note: row.note ?? undefined,
      operator_user_ids: row.operator_user_ids ?? undefined,
      form_extra: row.form_extra ?? undefined,
    });
    setRegisterOpen(true);
  };

  const closeRegister = () => {
    idempotency.reset();
    write.clearError();
    setRegisterOpen(false);
    setEditTarget(null);
    registerForm.resetFields();
  };

  return { registerOpen, editTarget, registerDirection, setRegisterDirection,
    registerForm, write, submitRegister, openRegister, openEdit, closeRegister, refreshAfterWrite };
}
