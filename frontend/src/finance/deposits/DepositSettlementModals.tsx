import { Input, Typography } from "antd";
import { DateField, MoneyInput, MoneyText, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { compareMoney } from "../../shared/lib/money";
import { requiredMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal } from "../shared/FundsActionModal";

function actionDateRules(paidOn?: string) {
  return [
    { required: true },
    { validator: async (_: unknown, value?: string) => {
      if (value && paidOn && value < paidOn) throw new Error(`操作日期不能早于实缴日期 ${paidOn}`);
    } },
  ];
}

export function ReleaseModal({ ctrl }: { ctrl: Pick<FinancePageController, "returnTarget" | "setReturnTarget" | "returnForm" | "submitReturn" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { returnTarget, setReturnTarget, returnForm, submitReturn, write, employees } = ctrl;
  return (
    <FundsActionModal
      title="押金释放" fieldCount={3}
      open={Boolean(returnTarget)} onCancel={() => { setReturnTarget(null); returnForm.resetFields(); }}
      scope="FUNDRELEASE" form={returnForm} onFinish={submitReturn}
      write={write} permission="deposit.post" submitLabel="确认释放"
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      intro={
        <>
          {returnTarget ? (
            <Typography.Paragraph type="secondary">
              押金占用合计 <MoneyText value={returnTarget.paid_amount} />；已释放 <MoneyText value={returnTarget.returned_amount} />；已损失 <MoneyText value={returnTarget.lost_amount} />；剩余可释放 <MoneyText value={returnTarget.remaining_amount} strong />。
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph type="warning">
            释放后相应减少押金占用，操作不可撤销；释放金额不得超过剩余可释放额。
          </Typography.Paragraph>
        </>
      }
    >
      <CfgItem
        name="amount"
        label="释放金额"
        rules={[
          ...requiredMoneyRules("释放金额"),
          () => ({
            validator(_rule: unknown, value: unknown) {
              if (!returnTarget || !value) return Promise.resolve();
              // 上限取后端下发的剩余可释放额（口径同押金「剩余」列），不在前端重算。
              const comparison = compareMoney(String(value), returnTarget.remaining_amount);
              if (comparison !== null && comparison > 0) {
                return Promise.reject(new Error(`释放金额不得超过剩余可释放额 ¥${returnTarget.remaining_amount}`));
              }
              return Promise.resolve();
            },
          }),
        ]}
      >
        <MoneyInput />
      </CfgItem>
      <CfgItem name="released_on" label="释放日期" rules={actionDateRules(returnTarget?.paid_on)} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
    </FundsActionModal>
  );
}

export function LossModal({ ctrl }: { ctrl: Pick<FinancePageController, "lossTarget" | "setLossTarget" | "lossForm" | "submitLoss" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { lossTarget, setLossTarget, lossForm, submitLoss, write, employees } = ctrl;
  return (
    <FundsActionModal
      title="登记押金损失" fieldCount={5}
      open={Boolean(lossTarget)} onCancel={() => { setLossTarget(null); lossForm.resetFields(); }}
      scope="FUNDLOSS" form={lossForm} onFinish={submitLoss}
      write={write} permission="deposit.post" submitLabel="确认损失"
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      intro={
        <Typography.Paragraph type="warning">
          登记损失后该押金占用相应扣减，操作不可撤销，请核对金额与费用分类。
        </Typography.Paragraph>
      }
    >
      <CfgItem name="amount" label="损失金额" rules={requiredMoneyRules("损失金额")}><MoneyInput /></CfgItem>
      <CfgItem name="lost_on" label="损失日期" rules={actionDateRules(lossTarget?.paid_on)} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      <CfgItem name="category" label="费用分类" rules={[{ required: true }]}><Input /></CfgItem>
      <CfgItem name="reason" label="损失原因" rules={[{ required: true }]}><Input.TextArea rows={3} /></CfgItem>
    </FundsActionModal>
  );
}
