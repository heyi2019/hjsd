import { useState } from "react";
import { clearApiCache, normalizeError } from "../../shared/api/client";
import { cashflowsApi } from "../../shared/api/cashflows.api";
import type { Cashflow } from "../../shared/api/types/finance";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import type { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { appMessage } from "../../shared/ui/appFeedback";

/** 工作室流水删除：保留版本冲突检查和当前弹窗保护。 */
export function useStudioDeleteActions({ write, refreshAfterWrite }: {
  write: ReturnType<typeof useAsyncAction>;
  refreshAfterWrite: (message: string) => void;
}) {
  const [deleteTarget, setDeleteTarget] = useState<Cashflow | null>(null);
  const deleteSession = useRequestSession(deleteTarget?.id);

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const token = deleteSession.current();
    await write.run(async () => {
      const { id, pool_id, occurred_on, direction, amount, flow_no, revision } = deleteTarget;
      if (!revision) throw new Error("缺少流水版本，请刷新后重新核对");
      try {
        await cashflowsApi.remove(id, { expected_revision: revision, expected: { pool_id, occurred_on, direction, amount } });
        if (!deleteSession.isCurrent(token)) return;
        appMessage.success("工作室收支已删除");
      } catch (error) {
        if (!deleteSession.isCurrent(token)) return;
        const { code } = normalizeError(error);
        if (code !== "VERSION_CONFLICT" && code !== "RESOURCE_NOT_FOUND") throw error;
        clearApiCache();
        appMessage.warning(code === "VERSION_CONFLICT"
          ? `流水 ${flow_no} 已被修改，请重新核对后再删除`
          : `流水 ${flow_no} 已不可见`);
      }
      setDeleteTarget(null);
      refreshAfterWrite("工作室收支刷新失败，请手动刷新");
    });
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

  return { deleteTarget, submitDelete, openDelete, closeDelete };
}
