import { Input } from "antd";
import { DateField, MoneyInput, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today } from "../../shared/lib/format";
import { requiredMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal, poolOptions } from "../shared/FundsActionModal";

export function ReconciliationModal({ ctrl }: { ctrl: Pick<FinancePageController, "reconciliationOpen" | "setReconciliationOpen" | "reconciliationForm" | "submitReconciliation" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady"> }) {
  const { reconciliationOpen, setReconciliationOpen, reconciliationForm, submitReconciliation, write, pools, employees } = ctrl;
  return (
    <FundsActionModal
      title="新增资金对账" fieldCount={8}
      open={reconciliationOpen} onCancel={() => { setReconciliationOpen(false); reconciliationForm.resetFields(); }}
      scope="FUNDRECON" form={reconciliationForm} onFinish={submitReconciliation}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["pool_id"] }}
      initialValues={{ reconciled_on: today() }}
      write={write} permission="deposit.post" submitLabel="提交对账" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="pool_id" label="资金账户" rules={[{ required: true }]}><Select aria-label="资金账户" options={poolOptions(pools)} /></CfgItem>
      <CfgItem name="reconciled_on" label="对账日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      <CfgItem name="account_label" label="对账账户" rules={[{ required: true }]} extra="同一资金账户 + 对账账户 + 对账日期只能对账一次，重复提交会被拒绝"><Input /></CfgItem>
      <CfgItem name="statement_balance" label="账面余额" rules={requiredMoneyRules("账面余额")}><MoneyInput /></CfgItem>
      <CfgItem name="reason" label="差异原因" extra="账面余额与系统余额不一致时必填；系统余额按创建时截至对账日期的已入账流水计算"><Input.TextArea rows={2} /></CfgItem>
      <CfgItem name="note" label="说明"><Input.TextArea rows={2} /></CfgItem>
    </FundsActionModal>
  );
}

export function ResolveModal({ ctrl }: { ctrl: Pick<FinancePageController, "resolveTarget" | "setResolveTarget" | "resolveForm" | "resolveReconciliation" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { resolveTarget, setResolveTarget, resolveForm, resolveReconciliation, write, employees } = ctrl;
  return (
    <FundsActionModal
      title="核销对账差异" fieldCount={2}
      open={Boolean(resolveTarget)} onCancel={() => { setResolveTarget(null); resolveForm.resetFields(); }}
      scope="FUNDCLEAR" form={resolveForm} onFinish={resolveReconciliation}
      write={write} permission="deposit.post" submitLabel="确认核销" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="reason" label="处理说明" rules={[{ required: true }]}><Input.TextArea rows={3} /></CfgItem>
    </FundsActionModal>
  );
}
