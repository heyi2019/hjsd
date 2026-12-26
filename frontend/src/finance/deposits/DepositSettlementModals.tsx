import { depositPermission } from "./depositPermission";
import { Input, Typography } from "antd";
import { DateField, MoneyInput, MoneyText, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { compareMoney } from "../../shared/lib/money";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal } from "../shared/FundsActionModal";
import { EvidenceImagesField } from "../../business/shared/forms/EvidenceImagesField";

function actionDateRules(paidOn?: string) {
  return [
    { required: true },
    { validator: async (_: unknown, value?: string) => {
      if (value && paidOn && value < paidOn) throw new Error(`操作日期不能早于实缴日期 ${paidOn}`);
    } },
  ];
}

function settlementAmountRules(label: string, remaining: string | undefined, remainingLabel: string) {
  return [
    ...requiredPositiveMoneyRules(label),
    { validator: async (_rule: unknown, value: unknown) => {
      if (value === undefined || value === null || value === "") return;
      if (remaining === undefined) return;
      const comparison = compareMoney(String(value), remaining);
      if (comparison !== null && comparison > 0) throw new Error(`${label}不得超过${remainingLabel} ¥${remaining}`);
    } },
  ];
}

export function ReleaseModal({ ctrl }: { ctrl: Pick<FinancePageController["deposit"], "returnTarget" | "setReturnTarget" | "returnForm" | "submitReturn" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { returnTarget, setReturnTarget, returnForm, submitReturn, write, employees } = ctrl;
  return (
    <FundsActionModal h5FormCards
      proofField={<EvidenceImagesField name="proof_images" title="释放凭证" wideUpload ocrAmountField="amount" />}
      title="押金释放" fieldCount={4}
      open={Boolean(returnTarget)} onCancel={() => { setReturnTarget(null); returnForm.resetFields(); }}
      scope="FUNDRELEASE" form={returnForm} onFinish={submitReturn}
      write={write} permission={depositPermission("release", returnTarget?.ledger_type)} submitLabel="确认释放"
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      desktopSummary={returnTarget && <div className="registration-design-summary" aria-label="押金摘要">
        <div><span>合作方编号</span><strong>{returnTarget.counterparty_no || "—"}</strong></div>
        <div><span>客户</span><strong>{returnTarget.customer_name || "—"}</strong></div>
        <div><span>占用金额</span><strong><MoneyText value={returnTarget.paid_amount} yuan /></strong></div>
        <div><span>剩余占用</span><strong><MoneyText value={returnTarget.remaining_amount} yuan /></strong></div>
      </div>}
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
        rules={settlementAmountRules("释放金额", returnTarget?.remaining_amount, "剩余可释放额")}
      >
        <MoneyInput />
      </CfgItem>
      <CfgItem hidden name="released_on" label="释放日期" rules={actionDateRules(returnTarget?.paid_on)} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
    </FundsActionModal>
  );
}

export function LossModal({ ctrl }: { ctrl: Pick<FinancePageController["deposit"], "lossTarget" | "setLossTarget" | "lossForm" | "submitLoss" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { lossTarget, setLossTarget, lossForm, submitLoss, write, employees } = ctrl;
  return (
    <FundsActionModal h5FormCards
      proofField={<EvidenceImagesField name="proof_images" title="损失凭证" wideUpload ocrAmountField="amount" />}
      title="登记押金损失" fieldCount={6}
      open={Boolean(lossTarget)} onCancel={() => { setLossTarget(null); lossForm.resetFields(); }}
      scope="FUNDLOSS" form={lossForm} onFinish={submitLoss}
      write={write} permission={depositPermission("loss", lossTarget?.ledger_type)} submitLabel="确认损失"
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      intro={
        <>
          {lossTarget && <Typography.Paragraph type="secondary">剩余可处理 <MoneyText value={lossTarget.remaining_amount} strong />。</Typography.Paragraph>}
          <Typography.Paragraph type="warning">
            登记损失后该押金占用相应扣减，操作不可撤销，请核对金额与费用分类。
          </Typography.Paragraph>
        </>
      }
    >
      <CfgItem name="amount" label="损失金额" rules={settlementAmountRules("损失金额", lossTarget?.remaining_amount, "剩余可处理额")}><MoneyInput /></CfgItem>
      <CfgItem hidden name="lost_on" label="损失日期" rules={actionDateRules(lossTarget?.paid_on)} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      <CfgItem name="category" label="费用分类" rules={[{ required: true }]}><Input /></CfgItem>
      <CfgItem name="reason" label="损失原因" rules={[{ required: true }]}><Input.TextArea rows={3} /></CfgItem>
    </FundsActionModal>
  );
}
