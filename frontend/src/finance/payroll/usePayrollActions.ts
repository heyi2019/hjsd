import { Form } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useState } from "react";
import { payrollApi, type PayrollProject, type PayrollRow } from "@/shared/api/payroll.api";
import type { Pool } from "@/shared/api/types/finance";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { compareMoney } from "@/shared/lib/money";
import { proofImagesPayload } from "@/shared/lib/proofImages";
import { appMessage } from "@/shared/ui/appFeedback";
import type { usePayrollPeriod } from "./usePayrollPeriod";

type Action = "item" | "payment" | "project" | "settings" | null;
type Values = { proof_images?: string[]; user_id: number; project_id: number; recognized_on: Dayjs; amount: string; note?: string;
  pool_id: number; occurred_on: Dayjs;
  name: string; kind: string; payday: number };

type PayrollActionOptions = {
  period: ReturnType<typeof usePayrollPeriod>;
  pools: Pool[];
  fundsReady: boolean;
  reloadFunds: () => Promise<unknown>;
};

export function usePayrollActions({ period, pools, fundsReady, reloadFunds }: PayrollActionOptions) {
  const { month, isChanging, loading, error, reload } = period;
  const payday = period.salary?.summary.payday;
  const [action, setAction] = useState<Action>(null);
  const [target, setTarget] = useState<PayrollRow | null>(null);
  const [projectEdit, setProjectEdit] = useState<PayrollProject | null>(null);
  const [form] = Form.useForm();
  const write = useAsyncAction();
  const draft = useIdempotencyDraft();
  const actionSession = useRequestSession(`${month}:${action ?? "page"}:${target?.user_id ?? ""}`);

  function open(next: Action, row: PayrollRow | null = null) {
    if (isChanging() || loading || error || write.isPending() || (next === "payment" && !fundsReady)) return false;
    draft.reset();
    write.clearError();
    form.resetFields();
    setTarget(row);
    setProjectEdit(null);
    setAction(next);
    if (next === "item") form.setFieldsValue({ recognized_on: dayjs(month) });
    if (next === "payment") form.setFieldsValue({ amount: row?.remaining, occurred_on: dayjs() });
    if (next === "settings") form.setFieldsValue({ payday });
    return true;
  }
  function close() {
    if (write.isPending()) return;
    setAction(null);
    setTarget(null);
    draft.reset();
  }
  async function execute(fn: () => Promise<unknown>, funds = false) {
    if (isChanging() || loading || error) return;
    const token = actionSession.current();
    const done = await write.run(async () => { await fn(); return true; });
    if (!done) return;
    if (funds) void Promise.resolve().then(reloadFunds).catch(() => {
      appMessage.warning("工资发放已登记，但资金余额刷新失败，请手动刷新");
    });
    if (!actionSession.isCurrent(token)) return;
    close();
    await reload();
  }
  async function submit(values: Values) {
    if (action === "item") return execute(() => payrollApi.addItem(month, target?.user_id ?? values.user_id, { recognized_on: values.recognized_on.format("YYYY-MM-DD"), project_id: values.project_id, amount: values.amount, note: values.note }, draft.get().key));
    if (action === "payment" && target && fundsReady) {
      if (!pools.some(pool => pool.id === values.pool_id && pool.status === "ACTIVE")) {
        form.setFields([{ name: "pool_id", errors: ["付款账户已不可用，请重新选择"] }]);
        return;
      }
      if (compareMoney(values.amount, target.remaining) === 1) {
        form.setFields([{ name: "amount", errors: ["发放金额不能超过待发金额"] }]);
        return;
      }
      const revision = target.revision;
      if (!revision) {
        await write.run(async () => { throw new Error("工资版本未就绪，请刷新后重新登记"); });
        return;
      }
      return execute(() => payrollApi.pay(month, target.user_id, { ...proofImagesPayload(values), expected_revision: revision, pool_id: values.pool_id, amount: values.amount, note: values.note, occurred_on: values.occurred_on.format("YYYY-MM-DD") }, draft.get().key), true);
    }
    if (action === "project") return execute(() => projectEdit ? payrollApi.updateProject(projectEdit.id, values.name, projectEdit.active) : payrollApi.createProject(values.name, values.kind));
    if (action === "settings") return execute(() => payrollApi.saveSettings(values.payday));
  }

  function editProject(project: PayrollProject) {
    if (!open("project")) return;
    setProjectEdit(project);
    form.setFieldsValue({ name: project.name, kind: project.kind });
  }

  return {
    action, target, form, projectEdit, write, open, close, submit, editProject,
    removeItem: (id: number) => execute(() => payrollApi.removeItem(id)),
    toggleProject: (project: PayrollProject) => execute(() => payrollApi.updateProject(project.id, project.name, !project.active)),
  };
}
