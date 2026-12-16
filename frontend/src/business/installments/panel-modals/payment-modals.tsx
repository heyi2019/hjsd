import { activePoolList } from "@/shared/lib/referenceOptions";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useEffect, useMemo } from "react";
import { poolsApi } from "../../../shared/api/pools.api";
import { useReferenceList } from "../../../shared/hooks/useReferenceList";
import { Form, Input, Typography } from "antd";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { DateField, MoneyInput, MoneyText, Select, dateValueFromEvent, dateValueProps } from "../../../shared/ui";
import { requiredPositiveMoneyRules } from "../../../shared/lib/validators";
import type { ContractTableController } from "../contracts/useContractTableController";
import { InstallmentActionModal } from "./_shared";

function PaymentPoolField({ previous, configurable = false }: { previous?: number | null; configurable?: boolean }) {
  const form = Form.useFormInstance();
  const { items, settled, loading, error, reload } = useReferenceList("pools", poolsApi.list);
  const active = useMemo(() => activePoolList(items), [items]);
  const ready = settled && !loading && !error;
  useEffect(() => {
    if (!ready) return;
    if (active.some((pool) => pool.id === form.getFieldValue("pool_id"))) return;
    const suggested = previous != null
      ? active.find((pool) => pool.id === previous)
      : active.find((pool) => pool.is_default) ?? (active.length === 1 ? active[0] : undefined);
    form.setFieldValue("pool_id", suggested?.id);
  }, [active, form, previous, ready]);
  return <CfgItem name="pool_id" label="本次收款账户" fixedLabel="本次收款账户" alwaysActive={!configurable} alwaysRequired={!configurable}
    extra={error ? <Typography.Link onClick={() => void reload().catch(() => undefined)}>账户加载失败，重新加载</Typography.Link> : undefined}
    rules={[{ required: true, message: "请选择本次收款账户" }, { validator: async (_, value) => {
      if (configurable && value == null) return;
      if (!ready || (value != null && !active.some((pool) => pool.id === value))) throw new Error("请选择可用的收款账户");
    } }]}>
    <Select allowClear={configurable} loading={loading} disabled={ready ? undefined : true} placeholder="请选择收款账户"
      options={active.map((pool) => ({ value: pool.id, label: pool.name }))} />
  </CfgItem>;
}

export function PayModal({ controller }: { controller: ContractTableController }) {
  const { employees, payForm, payTarget, paymentPermission, setPayTarget, submitPay, write } = controller;
  const mobile = useH5Viewport();
  const amountField = (
    <CfgItem name="amount" label="本次实收" rules={requiredPositiveMoneyRules("本次实收")}>
      <MoneyInput />
    </CfgItem>
  );
  return (
    <InstallmentActionModal
      title={payTarget ? `分期收款 · ${payTarget.inst_no}` : "分期收款"}
      open={Boolean(payTarget)}
      onCancel={() => setPayTarget(null)}
      scope="INSTPAY"
      form={payForm}
      onFinish={submitPay}
      write={write}
      permission={paymentPermission}
      submitLabel="确认收款"
      employees={employees}
      employeeDirectory={controller}
      testIdSuffix="installment-pay"
    >
      {mobile && payTarget && (
        <div className="installment-payment-summary">
          <strong>{payTarget.order.party_name || "—"}</strong>
          <span>剩余应收 ¥<MoneyText value={payTarget.remaining_receivable} /></span>
        </div>
      )}
      {mobile && amountField}
      {payTarget && <PaymentPoolField key={payTarget.id} previous={payTarget.last_payment_pool_id} configurable />}
      <CfgItem name="period_no" label="期次（0=首付，留空按到期顺序）">
        <Select
          allowClear
          options={(payTarget?.schedules ?? []).map((schedule) => ({
            value: schedule.period_no,
            label: schedule.period_no === 0 ? "首付" : `第 ${schedule.period_no} 期`,
          }))}
        />
      </CfgItem>
      {!mobile && amountField}
      <CfgItem
        name="paid_on"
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
  const { employees, settleForm, paymentPermission, settleTarget, setSettleTarget, submitSettleEarly, write } =
    controller;
  return (
    <InstallmentActionModal
      title={settleTarget ? `提前结清 · ${settleTarget.inst_no}` : "提前结清"}
      open={Boolean(settleTarget)}
      onCancel={() => setSettleTarget(null)}
      scope="INSTSETTLE"
      form={settleForm}
      onFinish={submitSettleEarly}
      write={write}
      permission={paymentPermission}
      submitLabel="确认提前结清"
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          剩余应收将逐期记入本次选择的账户。
        </Typography.Paragraph>
      }
      testIdSuffix="installment-settle"
    >
      {settleTarget && <PaymentPoolField key={settleTarget.id} previous={settleTarget.last_payment_pool_id} configurable />}
      <CfgItem
        name="paid_on"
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
      scope="INSTWAIVE"
      form={waiveForm}
      onFinish={submitWaive}
      write={write}
      permission="order.update"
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
        name="waived_on"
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
      scope="INSTEXTEND"
      form={extendForm}
      onFinish={submitExtend}
      write={write}
      permission="order.update"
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
