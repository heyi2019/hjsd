import { Form } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useState, type MutableRefObject } from "react";
import { appMessage } from "../../shared/ui/appFeedback";
import { clearApiCache, normalizeError } from "../../shared/api/client";
import { cashflowsApi } from "../../shared/api/cashflows.api";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { today } from "../../shared/lib/format";
import { formExtraOrUndefined, mergeFormExtra } from "../../shared/lib/formExtra";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import type { FinancePageController } from "../controller/useFinancePageController";

function dateText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof (value as { format?: unknown }).format === "function") {
    return (value as Dayjs).format("YYYY-MM-DD");
  }
  return "";
}

export function useStudioActions(pools: Pool[], ctrl: Pick<FinancePageController, "load" | "fundsReady"> | undefined, loadRef: MutableRefObject<() => Promise<void>>, onSaved?: () => void) {
  const [registerOpen, setRegisterOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Cashflow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Cashflow | null>(null);
  const [registerDirection, setRegisterDirection] = useState<string>("OUT");
  const [registerForm] = Form.useForm();
  const deleteSession = useRequestSession(deleteTarget?.id);
  const write = useAsyncAction();
  const idempotency = useIdempotencyDraft();
  const refreshAfterWrite = (message: string) => {
    void Promise.all([
      Promise.resolve().then(() => loadRef.current()),
      Promise.resolve().then(() => ctrl?.load()),
    ]).catch(() => appMessage.warning(message));
  };

  const submitRegister = async (values: Record<string, unknown>) => {
    if (ctrl && !ctrl.fundsReady) return;
    if (!pools.some((pool) => pool.id === Number(values.pool_id) && pool.status === "ACTIVE")) {
      registerForm.setFields([{ name: "pool_id", errors: ["资金账户已不可用，请重新选择"] }]);
      return;
    }
    const direction = values.direction;
    const editing = editTarget;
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
        note: (values.note as string) || null,
        operator_user_ids: values.operator_user_ids as number[] | undefined,
        form_extra: editing
          ? mergeFormExtra(values.form_extra, editing.form_extra)
          : formExtraOrUndefined(values.form_extra),
      };
      if (editing) {
        await cashflowsApi.update(editing.id, payload);
        appMessage.success("工作室收支已更新");
      } else {
        await cashflowsApi.create(payload, idempotency.get().key);
        appMessage.success(direction === "OUT" ? "支出已登记" : "收入已登记");
      }
      setRegisterOpen(false);
      setEditTarget(null);
      registerForm.resetFields();
      refreshAfterWrite("工作室收支已保存，但刷新失败，请手动刷新");
      onSaved?.();
    });
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const token = deleteSession.current();
    await write.run(async () => {
      const { id, pool_id, occurred_on, direction, amount, flow_no } = deleteTarget;
      try {
        await cashflowsApi.remove(id, { expected: { pool_id, occurred_on, direction, amount } });
        appMessage.success("工作室收支已删除");
      } catch (error) {
        const { code } = normalizeError(error);
        if (code !== "VERSION_CONFLICT" && code !== "RESOURCE_NOT_FOUND") throw error;
        clearApiCache();
        appMessage.warning(code === "VERSION_CONFLICT"
          ? `流水 ${flow_no} 已被修改，请重新核对后再删除`
          : `流水 ${flow_no} 已不可见`);
      }
      if (deleteSession.isCurrent(token)) setDeleteTarget(null);
      refreshAfterWrite("工作室收支刷新失败，请手动刷新");
    });
  };

  const openRegister = () => {
    idempotency.reset();
    write.clearError();
    setEditTarget(null);
    registerForm.resetFields();
    registerForm.setFieldsValue({ occurred_on: dayjs(today()), direction: "OUT", pool_id: pools.find((pool) => pool.status === "ACTIVE" && pool.is_default)?.id });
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

  const openDelete = (row: Cashflow) => {
    write.clearError();
    setDeleteTarget(row);
  };

  const closeDelete = () => {
    if (write.isPending()) return;
    write.clearError();
    setDeleteTarget(null);
  };

  return { registerOpen, editTarget, deleteTarget, registerDirection, setRegisterDirection,
    registerForm, write, submitRegister, submitDelete, openRegister, openEdit, closeRegister, openDelete, closeDelete };
}
