import { compareMoney, sumMoney } from "@/shared/lib/money";
import { Form, Input, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { InstallmentRefundFields } from "@/business/shared/cancellation/InstallmentRefundFields";
import { EvidenceImagesField } from "../../shared/forms/EvidenceImagesField";
import { DateField, MoneyInput, MoneyText, dateValueFromEvent, dateValueProps } from "../../../shared/ui";
import { cancelRefundIntro, installmentCancelLabel } from "@/business/shared/cancellation/cancellationCopy";
import type { ContractTableController } from "../contracts/useContractTableController";
import { InstallmentActionModal } from "./_shared";

export function RecoverModal({ controller }: { controller: ContractTableController }) {
  const { employees, recoverForm, recoverTarget, setRecoverTarget, submitRecover, write } = controller;
  const unpaid = recoverTarget ? sumMoney([recoverTarget.total_receivable, `-${recoverTarget.paid_amount}`]) : "0.00";
  return (
    <InstallmentActionModal
      title={recoverTarget ? `逾期回收 · ${recoverTarget.inst_no}` : "逾期回收"}
      open={Boolean(recoverTarget)}
      onCancel={() => setRecoverTarget(null)}
      contract={recoverTarget}
      scope="INSTRECOVER"
      form={recoverForm}
      onFinish={submitRecover}
      write={write}
      permission="installment.recover"
      submitLabel="确认回收"
      intro={
        <Typography.Paragraph type="secondary">
          回收成本为账号估值，不产生现金流水。确认后原合约结案，生成新库存订单；回收估值不抵减坏账。
        </Typography.Paragraph>
      }
      employees={employees}
      employeeDirectory={controller}
      testIdSuffix="installment-recover"
    >
      <CfgItem
        hidden name="occurred_on"
        label="回收日期"
        rules={[{ required: true }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      <CfgItem name="recovery_cost" label="回收成本" extra={<span>预计登记坏账 <MoneyText yuan strong value={compareMoney(unpaid, "0") === 1 ? unpaid : "0.00"} /></span>} alwaysActive rules={[{ required: true, message: "请填写回收成本" }, { pattern: /^\d+(?:\.\d{1,2})?$/, message: "请输入非负金额，最多两位小数" }]}>
        <MoneyInput placeholder="请输入回收成本" />
      </CfgItem>
      <CfgItem name="note" label="回收说明" alwaysActive alwaysRequired rules={[{ required: true, whitespace: true, message: "请填写回收说明" }]}>
        <Input.TextArea rows={2} />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function DeliverModal({ controller }: { controller: ContractTableController }) {
  const mobile = useH5Viewport();
  const proof = { name: "proof_files", title: "换绑凭证", required: true };
  const { deliverForm, deliverTarget, employees, setDeliverTarget, submitDeliver, write } = controller;
  return (
    <InstallmentActionModal
      title={deliverTarget ? `换绑交付 · ${deliverTarget.inst_no}` : "换绑交付"}
      open={Boolean(deliverTarget)}
      onCancel={() => setDeliverTarget(null)}
      contract={deliverTarget}
      scope="INSTDELIVER"
      form={deliverForm}
      onFinish={submitDeliver}
      write={write}
      permission="order.event.post"
      submitLabel="确认交付"
      employees={employees}
      employeeDirectory={controller}
      testIdSuffix="installment-deliver-extra"
      h5Proof={submit => <EvidenceImagesField {...proof} h5Submit={submit} />}
      outro={
        <Typography.Paragraph type="secondary">
          仅已结清合约可交付；交付不涉及金额，不生成现金流水，也不再确认收入。
        </Typography.Paragraph>
      }
    >
      <CfgItem name="bound_phone" label="换绑手机号">
        <Input placeholder="默认带出建单信息" />
      </CfgItem>
      <CfgItem name="bound_phone_owner" label="手机号绑定人">
        <Input placeholder="默认带出建单信息" />
      </CfgItem>
      <CfgItem
        hidden name="delivered_on"
        label="换绑日期"
        rules={[{ required: true }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      {!mobile && <EvidenceImagesField {...proof} compactUpload />}
      <CfgItem name="delivery_note" label="换绑说明">
        <Input.TextArea rows={2} />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function CancelModal({ controller }: { controller: ContractTableController }) {
  const mobile = useH5Viewport();
  const { cancelForm, cancelTarget, employees, setCancelTarget, submitCancel, write } = controller;
  const refund = Form.useWatch("refund_amount", cancelForm);
  const hasRefund = compareMoney(String(refund ?? ""), "0") === 1;
  return (
    <InstallmentActionModal
      title={cancelTarget ? `退款登记 · ${cancelTarget.inst_no}` : "退款登记"}
      open={Boolean(cancelTarget)}
      onCancel={() => setCancelTarget(null)}
      contract={cancelTarget}
      scope="INSTCANCEL"
      form={cancelForm}
      onFinish={submitCancel}
      write={write}
      permission={controller.refundPostingPermission}
      danger
      submitLabel={installmentCancelLabel(refund)}
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          {cancelRefundIntro(mobile)}
        </Typography.Paragraph>
      }
      desktopProof={hasRefund && <EvidenceImagesField name="proof_images" title="支付凭证" compactUpload />}
      h5Proof={hasRefund ? submit => <EvidenceImagesField name="proof_images" title="支付凭证" h5Submit={submit} /> : undefined}
      testIdSuffix="installment-cancel"
    >
      {cancelTarget && <InstallmentRefundFields paidAmount={cancelTarget.paid_amount} />}
      <CfgItem
        hidden name="cancelled_on"
        label="取消日期"
        rules={[{ required: true }]}
        getValueFromEvent={dateValueFromEvent}
        getValueProps={dateValueProps}
      >
        <DateField />
      </CfgItem>
      <CfgItem name="reason" label="取消原因" rules={[{ required: true }]}>
        <Input.TextArea rows={3} placeholder="请输入退款及取消原因" />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function DefaultModal({ controller }: { controller: ContractTableController }) {
  const { defaultForm, defaultTarget, employees, setDefaultTarget, submitDefault, write } = controller;
  return (
    <InstallmentActionModal
      title={defaultTarget ? `登记违约 · ${defaultTarget.inst_no}` : "登记违约"}
      open={Boolean(defaultTarget)}
      onCancel={() => setDefaultTarget(null)}
      contract={defaultTarget}
      scope="INSTDEFAULT"
      form={defaultForm}
      onFinish={submitDefault}
      write={write}
      permission="installment.default"
      danger
      submitLabel="确认登记违约"
      employees={employees}
      employeeDirectory={controller}
      intro={
        <Typography.Paragraph type="secondary">
          违约期间可继续收款或登记回收。追偿收齐并确认结清后，可办理换绑交付。
        </Typography.Paragraph>
      }
      testIdSuffix="installment-default"
    >
      <CfgItem name="reason" label="违约原因" rules={[{ required: true, message: "请填写违约原因" }]}>
        <Input.TextArea rows={3} />
      </CfgItem>
    </InstallmentActionModal>
  );
}
