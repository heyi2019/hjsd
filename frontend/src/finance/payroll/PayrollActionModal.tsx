import { CalendarOutlined, DollarCircleOutlined, FormOutlined, WalletOutlined } from "@ant-design/icons";
import { Alert, Form, Input, InputNumber, Typography } from "antd";
import type { ReactNode } from "react";
import { FundEvidenceField } from "@/business/shared/forms/EvidenceImagesField";
import type { Pool, PoolBalance } from "@/shared/api/types/finance";
import { FieldConfigScope } from "@/shared/forms/configurable-field/context";
import { EmployeeSelectControl } from "@/shared/forms/ResponsibleEmployeeSelect";
import type { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { hundredths } from "@/shared/lib/money";
import { requiredPositiveMoneyRules } from "@/shared/lib/validators";
import {
  BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, DateField,
  InlineError, MoneyInput, MoneyText, PermissionButton, Select,
} from "@/shared/ui";
import { poolOptions } from "../shared/poolOptions";
import type { usePayrollActions } from "./usePayrollActions";
import type { usePayrollPeriod } from "./usePayrollPeriod";

type PayrollActionModalProps = {
  actions: ReturnType<typeof usePayrollActions>;
  period: ReturnType<typeof usePayrollPeriod>;
  employeeOptions: ReturnType<typeof useEmployeeOptions>;
  employeeNotice: ReactNode;
  pools: Pool[];
  balances: Record<number, PoolBalance>;
  fundsReady: boolean;
  mobile: boolean;
};

export function PayrollActionModal({
  actions, period, employeeOptions, employeeNotice, pools, balances, fundsReady, mobile,
}: PayrollActionModalProps) {
  const { action, target, form, projectEdit, write, close, submit } = actions;
  const { month, periodEnd, projects, salary } = period;
  const isHistorical = salary?.summary.is_historical;
  const { employees, activeEmployees, error: employeeError, loading: employeesLoading, settled: employeesSettled } = employeeOptions;
  const selectedPool = Form.useWatch("pool_id", form) as number | undefined;
  const enteredAmount = Form.useWatch("amount", form) as string | undefined;
  const paymentAmount = hundredths(enteredAmount ?? "");
  const available = selectedPool && balances[selectedPool] ? hundredths(balances[selectedPool].available) : null;
  const desktopPayment = !mobile && action === "payment";
  const actionIcon = {
    item: <DollarCircleOutlined aria-hidden />,
    payment: <WalletOutlined aria-hidden />,
    project: <FormOutlined aria-hidden />,
    settings: <CalendarOutlined aria-hidden />,
  }[action ?? "item"];
  const submitDisabled = action === "payment" && !fundsReady;
  const submitLabel = mobile || !action ? "确认" : {
    item: isHistorical ? "确认" : "确认登记",
    payment: "确认登记发放",
    project: projectEdit ? "确认" : "确认新增",
    settings: "保存设置",
  }[action];
  return (
  <BusinessRegistrationModal desktopMinWidth={action === "item" || action === "payment" ? 900 : undefined} fieldCount={4} title={{ item: isHistorical ? "登记历史工资" : "登记奖金/扣款", payment: "登记工资发放", project: projectEdit ? "编辑工资项目" : "新增工资项目", settings: "设置发薪日" }[action ?? "item"]}
      h5FormCards footer={mobile ? null : undefined}
      desktopPresentation={{
        icon: actionIcon,
        hint: desktopPayment ? "仅登记发放，不自动转账" : undefined,
      }}
      wrapClassName="payroll-modal registration-design" open={Boolean(action)}
      okText={submitLabel} cancelText="取消"
      onCancel={close} onOk={() => form.submit()} confirmLoading={write.pending}
      okButtonProps={{ disabled: submitDisabled }}
      cancelButtonProps={{ disabled: desktopPayment && write.pending }}
      maskClosable={!write.pending} closable={!write.pending} destroyOnHidden
      formProps={{
        form,
        onFinish: values => void submit(values),
        disabled: write.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {action === "payment" && !fundsReady && <Alert type="warning" showIcon message="资金账户或余额未就绪，请重新加载后再登记发放。" />}
          {employeeNotice}
          {registrationForm}
        </>
      )}
    >
      {action === "item" && !target && <Typography.Paragraph>核算周期 {salary?.accounting_start ?? month} 至 {periodEnd}</Typography.Paragraph>}
      {target && (action === "payment" ? (
        <div className="payroll-payment-summary">
          <div><strong>{target.user_name}</strong><span>{salary?.accounting_start ?? month} 至 {periodEnd}</span></div>
          <div><span>待发金额</span><strong>¥ <MoneyText value={target.remaining} /></strong></div>
          {mobile && <span>仅登记发放，不自动转账</span>}
        </div>
      ) : <Typography.Paragraph>{target.user_name} · 核算周期 {salary?.accounting_start ?? month} 至 {periodEnd}</Typography.Paragraph>)}
      <FieldConfigScope scope="FUNDPAYROLL" active={action === "payment"}>
      <BusinessRegistrationSection title="工资信息" h5Icon={actionIcon} h5Submit={
        <CompactActions divider={false} cancelDisabled={write.pending}>
          <PermissionButton permission={action === "payment" ? "payroll.pay" : "payroll.manage"} type="primary"
            htmlType="submit" className="h5-form-submit" loading={write.pending} disabled={submitDisabled}>{submitLabel}</PermissionButton>
        </CompactActions>
      }>
      {action === "item" && <>
        {!target && <Form.Item name="user_id" label="员工" rules={[{ required: true }]}>
          {mobile || isHistorical
            ? <Select showSearch loading={employeesLoading} disabled={employeesLoading || Boolean(employeeError) || write.pending}
                optionFilterProp="label" options={employees.map(item => ({ value: item.id, label: item.display_name || item.username }))} />
            : <EmployeeSelectControl employees={activeEmployees} loading={employeesLoading}
                disabled={!employeesSettled || Boolean(employeeError) || write.pending} />}
        </Form.Item>}
        <Form.Item name="recognized_on" label="核算日期" rules={[{ required: true }]}>
          <DateField allowClear={false} disabledDate={day => day.format("YYYY-MM-DD") < (salary?.accounting_start ?? month) || day.format("YYYY-MM-DD") > periodEnd} />
        </Form.Item>
        <Form.Item name="project_id" label="工资项目" rules={[{ required: true }]}><Select options={projects.filter(item => item.active).map(item => ({ value: item.id, label: `${item.name}（${item.kind === "BONUS" ? "奖金" : "扣款"}）` }))} /></Form.Item>
      </>}
      {action === "payment" && <>
        <Form.Item name="pool_id" label="付款账户" rules={[{ required: true }]}>
          <Select placeholder={desktopPayment ? "请选择付款账户" : undefined} options={poolOptions(pools)} />
        </Form.Item>
        <Form.Item hidden name="occurred_on" label="发放日期" rules={[{ required: true }]}><DateField /></Form.Item>
      </>}
      {action === "payment" && paymentAmount !== null && available !== null && paymentAmount > available ? <Alert type="warning" showIcon message="该账户可用余额不足，登记后余额可能为负。" /> : null}
      {["item", "payment"].includes(action ?? "") && <Form.Item name="amount" label={action === "payment" ? "员工实发金额" : "金额"} rules={requiredPositiveMoneyRules("金额", { maxIntegerDigits: 16 })}><MoneyInput /></Form.Item>}
      {(action === "item" || action === "payment") && <Form.Item name="note" label="备注"><Input.TextArea placeholder={desktopPayment ? "选填" : undefined} /></Form.Item>}
      {action === "payment" && <FundEvidenceField title="发放凭证" amountField="amount" />}
      {action === "project" && <><Form.Item name="name" label="项目名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="kind" label="类型" rules={[{ required: true }]}><Select disabled={Boolean(projectEdit)} options={[{ value: "BONUS", label: "奖金" }, { value: "DEDUCTION", label: "扣款" }]} /></Form.Item></>}
      {action === "settings" && <Form.Item name="payday" label="每月发薪日" rules={[{ required: true }]}><InputNumber min={1} max={31} precision={0} /></Form.Item>}
      </BusinessRegistrationSection>
      </FieldConfigScope>
      </BusinessRegistrationModal>
  );
}
