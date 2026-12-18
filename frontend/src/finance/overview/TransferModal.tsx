import { H5TransferPreview } from "@h5/finance/overview/H5TransferPreview";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form, Input } from "antd";
import { DateField, MoneyInput, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today } from "../../shared/lib/format";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { useOverviewPools } from "./useOverviewPools";
import { FundsActionModal, poolOptions } from "../shared/FundsActionModal";

export function TransferModal({ ctrl }: { ctrl: Pick<FinancePageController, "transferOpen" | "closeTransfer" | "transferForm" | "submitTransfer" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady" | "balances"> }) {
  const mobile = useH5Viewport();
  const { transferOpen, closeTransfer, transferForm, submitTransfer, write, pools, employees } = ctrl;
  const { rows } = useOverviewPools(pools);
  const source = Form.useWatch<number>("source_pool_id", transferForm);
  const target = Form.useWatch<number>("target_pool_id", transferForm);
  const choices = (other?: number) => poolOptions(rows).map((option) => ({
    ...option, disabled: option.disabled || option.value === other,
  }));
  return (
    <FundsActionModal h5Create h5Sheet
      title={mobile ? "划转" : "资金账户划转"} fieldCount={6}
      open={transferOpen} onCancel={closeTransfer}
      scope="FUNDTRANSFER" form={transferForm} onFinish={submitTransfer}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["source_pool_id", "target_pool_id"] }}
      initialValues={{ occurred_on: today() }}
      intro={mobile && transferOpen && ctrl.fundsReady && (source != null || target != null) &&
        <H5TransferPreview source={source} target={target} pools={rows} balances={ctrl.balances} />}
      write={write} permission="finance.transfer" submitLabel="确认划转" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="source_pool_id" fixedLabel="转出资金账户" rules={[{ required: true }]}><Select placeholder={mobile ? "选择转出账户" : undefined} options={choices(target)} /></CfgItem>
      <CfgItem name="target_pool_id" fixedLabel="转入资金账户" rules={[{ required: true }]}><Select placeholder={mobile ? "选择转入账户" : undefined} options={choices(source)} /></CfgItem>
      <CfgItem name="amount" label="划转金额" rules={requiredPositiveMoneyRules("划转金额")}><MoneyInput placeholder={mobile ? "填写划转金额" : undefined} /></CfgItem>
      <CfgItem name="occurred_on" label="划转日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      <CfgItem name="note" label="说明"><Input placeholder={mobile ? "填写划转说明" : undefined} /></CfgItem>
    </FundsActionModal>
  );
}
