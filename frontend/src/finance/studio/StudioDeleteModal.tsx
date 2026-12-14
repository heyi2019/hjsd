import { DeleteOutlined } from "@ant-design/icons";
import type { Pool } from "../../shared/api/types/finance";
import type { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { BusinessActionModal, InlineError, MoneyText } from "../../shared/ui";
import type { useStudioDeleteActions } from "./useStudioDeleteActions";

export function StudioDeleteModal({ pools, actions, write }: {
  pools: Pool[];
  actions: Pick<ReturnType<typeof useStudioDeleteActions>, "deleteTarget" | "submitDelete" | "closeDelete">;
  write: ReturnType<typeof useAsyncAction>;
}) {
  const { deleteTarget, submitDelete, closeDelete } = actions;
  return (
    <>
      {deleteTarget && <BusinessActionModal
        size="compact"
        desktopPresentation={{ icon: <DeleteOutlined aria-hidden /> }}
        wrapClassName="studio-delete-modal"
        title="删除工作室收支"
        open
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ disabled: write.pending }}
        confirmLoading={write.pending}
        closable={!write.pending}
        maskClosable={!write.pending}
        onOk={submitDelete}
        onCancel={closeDelete}
      >
        <InlineError error={write.error} />
        <p>确认删除 {deleteTarget.occurred_on} 的流水 {deleteTarget.flow_no}？</p>
        <p>{pools.find((pool) => pool.id === deleteTarget.pool_id)?.name ?? `账户 ${deleteTarget.pool_id}`} · {deleteTarget.direction === "OUT" ? "支出" : "收入"} <MoneyText value={deleteTarget.amount} /> 元。删除后将重新计算收支合计和账户余额。</p>
      </BusinessActionModal>}
    </>
  );
}
