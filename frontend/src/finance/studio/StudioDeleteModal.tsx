import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DeleteOutlined, ExclamationCircleOutlined } from "@ant-design/icons";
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
  const mobile = useH5Viewport();
  const account = deleteTarget && (pools.find(pool => pool.id === deleteTarget.pool_id)?.name ?? `账户 ${deleteTarget.pool_id}`);
  const expense = deleteTarget?.direction === "OUT";
  const direction = expense ? "支出" : "收入";
  const impact = "删除后将重新计算收支合计和账户余额。";
  return (
    <>
      {deleteTarget && <BusinessActionModal
        size="compact" h5Card h5Sheet="adaptive"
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
        {mobile ? <>
          <div className="studio-delete-amount">
            <span>{direction}金额</span>
            <MoneyText value={deleteTarget.amount} tone={expense ? "expense" : "income"} strong yuan />
          </div>
          <dl className="studio-delete-details">
            <dt>流水编号</dt><dd>{deleteTarget.flow_no}</dd>
            <dt>日期</dt><dd>{deleteTarget.occurred_on}</dd>
            <dt>账户</dt><dd>{account}</dd>
          </dl>
          <p className="studio-delete-impact"><ExclamationCircleOutlined aria-hidden />{impact}</p>
        </> : <>
          <p>确认删除 {deleteTarget.occurred_on} 的流水 {deleteTarget.flow_no}？</p>
          <p>{account} · {direction} <MoneyText value={deleteTarget.amount} /> 元。{impact}</p>
        </>}
      </BusinessActionModal>}
    </>
  );
}
