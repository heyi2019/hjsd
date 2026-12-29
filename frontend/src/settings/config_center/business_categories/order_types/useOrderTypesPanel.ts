import { Form } from "antd";
import { useCallback, useState } from "react";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import type { OrderType } from "@/shared/api/types/orders";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useMountedRef } from "@/shared/hooks/useMountedRef";
import { moveAdjacent } from "@/shared/lib/moveAdjacent";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { appMessage } from "@/shared/ui/appFeedback";

export function useOrderTypesPanel() {
  const load = useCallback(() => orderTypesApi.list(), []);
  const { data, loading, error: loadError, reload } = useSettingsResource(load);
  const rows = data ?? [];
  const mounted = useMountedRef();
  const listAction = useAsyncAction();
  const editAction = useAsyncAction();
  const [moving, setMoving] = useState<{ id: number; offset: number }>();
  const [editTarget, setEditTarget] = useState<OrderType | null>(null);
  const [editForm] = Form.useForm();
  const session = useRequestSession(editTarget?.id);
  const unavailable = loading || Boolean(loadError);
  const disabled = unavailable || listAction.pending || editAction.pending || !!editTarget;

  const reloadPanel = () => {
    listAction.clearError();
    return reload();
  };

  const writeList = async (save: () => Promise<unknown>, feedback: string) => {
    if (disabled || editAction.isPending()) return;
    await listAction.run(async () => {
      await save();
      if (!mounted.current) return;
      appMessage.success(feedback);
      await reload();
    });
  };

  const toggleActive = (row: OrderType) => writeList(
    () => orderTypesApi.setActive(row.id, !row.is_active),
    row.name + (row.is_active ? "已停用" : "已启用"),
  );

  const move = async (row: OrderType, offset: -1 | 1) => {
    if (disabled || listAction.isPending()) return;
    const ids = rows.map(item => item.id);
    const index = ids.indexOf(row.id);
    const reordered = moveAdjacent(ids, index, offset);
    if (!reordered) return;
    setMoving({ id: row.id, offset });
    try {
      await writeList(() => orderTypesApi.reorder(reordered, ids), row.name + "已移至第 " + (index + offset + 1) + " 位");
    } finally {
      if (mounted.current) setMoving(undefined);
    }
  };

  const edit = (row: OrderType) => {
    if (disabled || listAction.isPending()) return;
    editAction.clearError();
    setEditTarget(row);
  };
  const close = () => setEditTarget(null);
  const update = async (values: Record<string, unknown>) => {
    if (!editTarget || listAction.isPending() || unavailable) return;
    const name = String(values.name ?? editTarget.name).trim();
    if (!name) {
      editForm.setFields([{ name: "name", errors: ["请输入业务类型名称"] }]);
      return;
    }
    const token = session.current();
    await editAction.run(async () => {
      await orderTypesApi.update(editTarget.id, {
        name,
        is_zero_principal: values.is_zero_principal === undefined ? editTarget.is_zero_principal : Boolean(values.is_zero_principal),
        description: values.description === undefined ? editTarget.description : (values.description as string) || null,
      });
      if (!session.isCurrent(token)) return;
      appMessage.success("业务类型已更新");
      close();
      await reloadPanel();
    });
  };
  return { rows, loading, loadError, error: listAction.error ?? loadError, reloadPanel,
    disabled, moving, move, toggleActive, edit, editTarget, editForm, editAction, update,
    cancel: () => { if (!editAction.isPending()) close(); } };
}
