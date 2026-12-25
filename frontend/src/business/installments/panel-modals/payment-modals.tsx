import { EvidenceImagesField } from "../../shared/forms/EvidenceImagesField";
import { PaymentPoolField } from "../../shared/PaymentPoolField";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { compareMoney, sumMoney } from "../../../shared/lib/money";
import { Form, Input, Typography } from "antd";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { DateField, MoneyInput, MoneyText, Select, dateValueFromEvent, dateValueProps } from "../../../shared/ui";
import { requiredPositiveMoneyRules } from "../../../shared/lib/validators";
import type { ContractTableController } from "../contracts/useContractTableController";
import { InstallmentActionModal } from "./_shared";

export function PayModal({ controller }: { controller: ContractTableController }) {
  const { employees, payForm, payTarget, setPayTarget, submitPay, write } = controller;
  const mobile = useH5Viewport();
  const period = Form.useWatch("period_no", payForm);
  const contractRemaining = payTarget?.remaining_receivable ?? "0.00";
  const schedules = compareMoney(contractRemaining, "0") === 1 ? payTarget?.schedules ?? [] : [];
  const periods = schedules.map(schedule => {
    // 旧响应和演示数据可能尚未包含逐期余额。
    const remaining = schedule.remaining_amount ?? sumMoney([schedule.due_amount, `-${schedule.received_amount}`, `-${schedule.waived_amount ?? "0"}`]);
    const name = schedule.period_no === 0 ? "首付" : `第 ${schedule.period_no} 期`;
    return { value: schedule.period_no, due: schedule.due_on, remaining, name,
      label: `${name} · ${schedule.due_on} · 剩余 ¥${remaining}` };
  }).filter(item => compareMoney(item.remaining, "0") === 1)
    .sort((a, b) => a.due.localeCompare(b.due) || a.value - b.value);
  const selected = (value?: number) => value == null ? periods[0] : periods.find(item => item.value === value);
  const limit = (value?: number) => {
    const remaining = selected(value)?.remaining ?? "0.00";
    return compareMoney(remaining, contractRemaining) === 1 ? contractRemaining : remaining;
  };
  const current = selected(period);
  const amountField = (
    <CfgItem name="amount" label="本次实收" dependencies={["period_no"]}
      extra={current ? `本次收${current.name}，最多可收 ¥${limit(period)}` : "当前没有可收期次"}
      rules={[...requiredPositiveMoneyRules("本次实收"), ({ getFieldValue }) => ({
        async validator(_, value) {
          const maximum = limit(getFieldValue("period_no"));
          if (value && compareMoney(String(value), maximum) === 1) throw new Error(`本次实收不能超过 ¥${maximum}`);
        },
      })]}>
      <MoneyInput prefix={mobile ? undefined : "¥"} suffix={mobile ? undefined : ""}
        placeholder={mobile ? "请输入实收金额" : undefined} />
    </CfgItem>
  );
  return (
    <InstallmentActionModal
      title={payTarget ? `分期收款 · ${payTarget.inst_no}` : "分期收款"}
      open={Boolean(payTarget)}
      onCancel={() => setPayTarget(null)}
      contract={payTarget}
      scope="INSTPAY"
      form={payForm}
      onFinish={submitPay}
      write={write}
      permission="installment.pay"
      submitLabel="确认收款"
      employees={employees}
      employeeDirectory={controller}
      desktopProof={<EvidenceImagesField name="proof_images" title="支付凭证" compactUpload />}
      h5Proof={submit => <EvidenceImagesField name="proof_images" title="支付凭证" h5Submit={submit} />}
      testIdSuffix="installment-pay"
    >
      {mobile && payTarget && (
        <div className="installment-payment-summary">
          {payTarget.order.party_name && <strong>{payTarget.order.party_name}</strong>}
          <span>剩余应收</span>
          <MoneyText yuan strong value={payTarget.remaining_receivable} />
        </div>
      )}
      {amountField}
      {payTarget && <PaymentPoolField key={payTarget.id} previous={payTarget.last_payment_pool_id} />}
      <CfgItem name="period_no" label={mobile ? "期次（0=首付，留空按到期顺序）" : "期次"} tooltip="0 为首付，留空按到期顺序收款">
        <Select
          allowClear
          placeholder="留空按到期顺序收款"
          options={periods}
        />
      </CfgItem>

      <CfgItem
        hidden name="paid_on"
        label="收款日期"
        rules={[{ required: true }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function SettleModal({ controller }: { controller: ContractTableController }) {
  const recovered = controller.settleTarget?.status === "DEFAULTED";
  const { employees, settleForm, settleTarget, setSettleTarget, submitSettleEarly, write } =
    controller;
  return (
    <InstallmentActionModal
      title={settleTarget ? `${recovered ? "确认追偿结清" : "提前结清"} · ${settleTarget.inst_no}` : "提前结清"}
      open={Boolean(settleTarget)}
      onCancel={() => setSettleTarget(null)}
      contract={settleTarget}
      scope="INSTSETTLE"
      form={settleForm}
      onFinish={submitSettleEarly}
      write={write}
      permission="installment.settle"
      submitLabel={recovered ? "确认追偿结清" : "确认提前结清"}
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          {recovered ? "追偿已收齐。确认后合约转为已结清，保留违约记录，不再生成收款。" : <>本次收款金额 ¥<MoneyText value={settleTarget?.remaining_receivable ?? "0.00"} />，逐期记入所选账户。</>}
        </Typography.Paragraph>
      }
      desktopProof={!recovered && <EvidenceImagesField name="proof_images" title="支付凭证" compactUpload />}
      h5Proof={recovered ? undefined : submit => <EvidenceImagesField name="proof_images" title="支付凭证" h5Submit={submit} />}
      testIdSuffix="installment-settle"
    >
      {settleTarget && !recovered && <PaymentPoolField key={settleTarget.id} previous={settleTarget.last_payment_pool_id} />}
      <CfgItem
        hidden name="paid_on"
        label="结清日期"
        rules={[{ required: true, message: "请选择结清日期" }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      <CfgItem name="note" label="备注">
        <Input.TextArea rows={2} placeholder="可选" />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function WaiveModal({ controller }: { controller: ContractTableController }) {
  const { employees, waiveForm, waiveTarget, setWaiveTarget, submitWaive, write } = controller;
  return (
    <InstallmentActionModal
      title={waiveTarget ? `期次减免 · 第 ${waiveTarget.period_no} 期` : "期次减免"}
      open={Boolean(waiveTarget)}
      onCancel={() => setWaiveTarget(null)}
      contract={controller.rows.find(row => row.id === waiveTarget?.installment_id)}
      scope="INSTWAIVE"
      form={waiveForm}
      onFinish={submitWaive}
      write={write}
      permission="installment.waive"
      submitLabel="确认减免"
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          已收款的期次不可减免；减免额不得超过该期未收金额，未减免部分仍需收款。
        </Typography.Paragraph>
      }
      testIdSuffix="installment-waive"
    >
      <CfgItem name="amount" label="减免金额" rules={requiredPositiveMoneyRules("减免金额")}>
        <MoneyInput />
      </CfgItem>
      <CfgItem
        hidden name="waived_on"
        label="减免日期"
        rules={[{ required: true, message: "请选择减免日期" }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      <CfgItem name="reason" label="减免原因" rules={[{ required: true, message: "请填写减免原因" }]}>
        <Input.TextArea rows={2} />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function ExtendModal({ controller }: { controller: ContractTableController }) {
  const { employees, extendForm, extendTarget, setExtendTarget, submitExtend, write } = controller;
  return (
    <InstallmentActionModal
      title={
        extendTarget
          ? `期次展期 · 第 ${extendTarget.period_no} 期`
          : "期次展期"
      }
      open={Boolean(extendTarget)}
      onCancel={() => setExtendTarget(null)}
      contract={controller.rows.find(row => row.id === extendTarget?.installment_id)}
      scope="INSTEXTEND"
      form={extendForm}
      onFinish={submitExtend}
      write={write}
      permission="installment.extend"
      submitLabel="确认展期"
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          {extendTarget ? `原到期日：${extendTarget.due_on}。` : ""}新到期日必须晚于原到期日；如果仍早于今天，该期仍为逾期。
        </Typography.Paragraph>
      }
      testIdSuffix="installment-extend"
    >
      <CfgItem
        name="new_due_on"
        label="新到期日"
        rules={[{ required: true, message: "请选择新到期日" }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      <CfgItem name="reason" label="展期原因" rules={[{ required: true, message: "请填写展期原因" }]}>
        <Input.TextArea rows={2} />
      </CfgItem>
    </InstallmentActionModal>
  );
}
