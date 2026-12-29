import { ReconciliationSummary } from "./ReconciliationSummary";
import { Input } from "antd";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import type { FinancePageController } from "../../controller/useFinancePageController";
import { FundsActionModal } from "../../shared/FundsActionModal";

export function ResolveReconciliationModal({ ctrl }: { ctrl: Pick<FinancePageController["reconciliation"], "resolveTarget" | "setResolveTarget" | "resolveForm" | "resolveReconciliation" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { resolveTarget, setResolveTarget, resolveForm, resolveReconciliation, write, employees } = ctrl;
  return (
    <FundsActionModal h5FormCards
      title="核销对账差异" fieldCount={2}
      desktopSummary={resolveTarget && <ReconciliationSummary row={resolveTarget} />}
      open={Boolean(resolveTarget)} onCancel={() => { setResolveTarget(null); resolveForm.resetFields(); }}
      scope="FUNDCLEAR" form={resolveForm} onFinish={resolveReconciliation}
      write={write} permission="reconciliation.resolve" submitLabel="确认核销" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="reason" label="处理说明" rules={[{ required: true }, { whitespace: true, message: "请填写处理说明" }]}>
        <Input.TextArea rows={3} placeholder="请说明差异原因及核销依据" />
      </CfgItem>
    </FundsActionModal>
  );
}
