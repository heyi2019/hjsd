import { Form, Input, Typography } from "antd";
import { useEffect, useRef } from "react";
import { DateField, MoneyInput, MoneyText, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today } from "../../shared/lib/format";
import { compareMoney } from "../../shared/lib/money";
import { requiredMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal, poolOptions } from "../shared/FundsActionModal";
import { DepositCounterpartyField } from "./DepositCounterpartyField";
import { DepositSourceOrderField } from "./DepositSourceOrderField";
import { ParticipantChoice, useParticipantChoice } from "../../shared/forms/ParticipantChoice";

function actionDateRules(paidOn?: string) {
  return [
    { required: true },
    { validator: async (_: unknown, value?: string) => {
      if (value && paidOn && value < paidOn) throw new Error(`操作日期不能早于实缴日期 ${paidOn}`);
    } },
  ];
}

export function DepositModal({ ctrl }: { ctrl: Pick<FinancePageController, "depositOpen" | "depositEditTarget" | "closeDeposit" | "depositForm" | "submitDeposit" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady"> }) {
  const { depositOpen, depositEditTarget, closeDeposit, depositForm, submitDeposit, write, pools, employees } = ctrl;
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (!depositOpen) { defaultApplied.current = false; return; }
    if (defaultApplied.current || !ctrl.fundsReady) return;
    defaultApplied.current = true;
    const defaultPool = pools.find((pool) => pool.status === "ACTIVE" && pool.is_default);
    if (!depositEditTarget && defaultPool && depositForm.getFieldValue("pool_id") == null && !depositForm.isFieldTouched("pool_id")) {
      depositForm.setFieldValue("pool_id", defaultPool.id);
    }
  }, [depositOpen, depositEditTarget, depositForm, ctrl.fundsReady, pools]);
  const businessDeposit = (Form.useWatch("ledger_type", depositForm) ?? "BUSINESS") === "BUSINESS";
  const mode = Form.useWatch("counterparty_mode", depositForm);
  const draft = Form.useWatch("counterparty_input", depositForm);
  const choice = useParticipantChoice(depositOpen ? JSON.stringify([depositEditTarget?.id, mode, draft?.display_name, draft?.type]) : null);
  return (
    <FundsActionModal
      title={depositEditTarget ? "编辑押金占用" : "新增押金占用"} fieldCount={9} wrapClassName="deposit-modal"
      open={depositOpen} onCancel={closeDeposit}
      scope="FUNDDEPOSIT" form={depositForm} onFinish={(values) => submitDeposit(values, choice)}
      submitDisabled={choice.needsChoice}
      intro={<ParticipantChoice choice={choice} counterpartyLabel="合作方" disabled={write.pending} />}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["pool_id"] }}
      initialValues={{ paid_on: today(), ledger_type: "BUSINESS" }}
      write={write} permission="deposit.post" submitLabel={depositEditTarget ? "保存修改" : "提交"}
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true }]}>
        <Select aria-label="资金账户" options={poolOptions(pools)} />
      </CfgItem>
      <Form.Item name="ledger_type" label="押金性质" rules={[{ required: true }]}>
        <Select aria-label="押金性质" onChange={(ledger) => {
          if (ledger === "STUDIO") depositForm.setFieldValue("source_order_id", undefined);
        }} options={[
          { value: "BUSINESS", label: "业务押金" },
          { value: "STUDIO", label: "工作室运营押金" },
        ]} />
      </Form.Item>
      <CfgItem name="amount" label="占用金额" rules={requiredMoneyRules("占用金额")}>
        <MoneyInput />
      </CfgItem>
      {depositOpen && <DepositCounterpartyField key={depositEditTarget?.id ?? "create"} required={businessDeposit} deposit={depositEditTarget} />}
      {depositOpen && businessDeposit && <DepositSourceOrderField key={`source-order-${depositEditTarget?.id ?? "create"}`} />}
      <CfgItem name="paid_on" label="占用日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
      <CfgItem name="expected_release_on" label="预计释放日期" getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
      <CfgItem name="note" label="说明" className="deposit-modal__note">
        <Input.TextArea rows={2} />
      </CfgItem>
    </FundsActionModal>
  );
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

export function CancelModal({ ctrl }: { ctrl: Pick<FinancePageController, "cancelTarget" | "setCancelTarget" | "cancelForm" | "submitCancelDeposit" | "write" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees"> }) {
  const { cancelTarget, setCancelTarget, cancelForm, submitCancelDeposit, write, employees } = ctrl;
  return (
    <FundsActionModal
      title="取消押金" fieldCount={3}
      open={Boolean(cancelTarget)} onCancel={() => { setCancelTarget(null); cancelForm.resetFields(); }}
      scope="FUNDCANCEL" form={cancelForm} onFinish={submitCancelDeposit}
      write={write} permission="deposit.post" submitLabel="确认取消" danger
      employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
      intro={
        <>
          {cancelTarget ? (
            <Typography.Paragraph type="secondary">
              押金占用合计 <MoneyText value={cancelTarget.paid_amount} />，尚未发生任何退还或损失。
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph type="warning">
            取消用于「押金登记有误 / 租约取消且押金从未实际占用」。系统会按占用全额自动生成冲正流水，操作不可撤销；已发生退还或损失的押金请改用释放 / 登记损失。
          </Typography.Paragraph>
        </>
      }
    >
      <CfgItem name="cancelled_on" label="取消日期" rules={actionDateRules(cancelTarget?.paid_on)} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
      <CfgItem name="reason" label="取消原因" rules={[{ required: true, message: "请填写取消原因" }]}>
        <Input.TextArea rows={3} />
      </CfgItem>
    </FundsActionModal>
  );
}
