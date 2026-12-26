import "@/shared/ui/modals/RegistrationDesign.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DeleteOutlined, ExclamationCircleOutlined } from "@ant-design/icons";
import type { Pool } from "../../shared/api/types/finance";
import type { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { BusinessActionModal, InlineError, MoneyText } from "../../shared/ui";
import type { useStudioDeleteActions } from "./useStudioDeleteActions";
import { usePoolIndex } from "../shared/usePoolIndex";

export function StudioDeleteModal({ pools, actions, write, label }: {
  label?: (category: string, direction: string) => string | undefined;
  pools: Pool[];
  actions: Pick<ReturnType<typeof useStudioDeleteActions>, "deleteTarget" | "submitDelete" | "closeDelete">;
  write: ReturnType<typeof useAsyncAction>;
}) {
  const { deleteTarget, submitDelete, closeDelete } = actions;
  const mobile = useH5Viewport();
  const { poolNames } = usePoolIndex(pools);
  const account = deleteTarget && (poolNames.get(deleteTarget.pool_id) ?? `账户 ${deleteTarget.pool_id}`);
  const expense = deleteTarget?.direction === "OUT";
  const direction = expense ? "支出" : "收入";
  const impact = "删除后将重新计算收支合计和账户余额。";
  const details = deleteTarget && <>
    <dt>科目</dt><dd>{label?.(deleteTarget.category, deleteTarget.direction) ?? deleteTarget.category}</dd>
    {deleteTarget.note && <><dt>备注</dt><dd>{deleteTarget.note}</dd></>}
  </>;
  return (
    <>
      {deleteTarget && <BusinessActionModal
        size="compact" h5Card h5Sheet="adaptive"
        desktopPresentation={{ icon: <DeleteOutlined aria-hidden /> }}
        wrapClassName={mobile ? "studio-delete-modal" : "studio-delete-modal registration-design desktop-form-dialog"}
        title={deleteTarget.category === "投资款" || deleteTarget.category === "利润提取" ? `删除${deleteTarget.category}` : "删除工作室收支"}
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
            {details}
          </dl>
          <p className="studio-delete-impact"><ExclamationCircleOutlined aria-hidden />{impact}</p>
        </> : <>
          <p>删除后将从有效流水及汇总中排除，原凭证和审计记录仍保留。</p>
          <dl className="studio-delete-details">
            <dt>流水编号</dt><dd>{deleteTarget.flow_no}</dd>
            <dt>发生日期</dt><dd>{deleteTarget.occurred_on}</dd>
            <dt>资金账户</dt><dd>{account}</dd>
            <dt>{direction}金额</dt><dd><MoneyText value={deleteTarget.amount} yuan /></dd>
            {details}
          </dl>
          <p>{impact}</p>
        </>}
      </BusinessActionModal>}
    </>
  );
}
