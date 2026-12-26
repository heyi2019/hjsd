import { compareMoney, sumMoney } from "@/shared/lib/money";
import { Form, Input, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { InstallmentRefundFields } from "@/business/shared/cancellation/InstallmentRefundFields";
import { EvidenceImagesField } from "../../shared/forms/EvidenceImagesField";
import { MoneyInput, MoneyText } from "../../../shared/ui";
import { cancelRefundIntro, installmentCancelLabel } from "@/business/shared/cancellation/cancellationCopy";
import type { ContractTableController } from "../hooks/useContractTableController";
import { ActionDate, InstallmentActionModal } from "./InstallmentActionModal";

export function RecoverModal({ controller }: { controller: ContractTableController }) {
  const { submitRecover, modal: { recoverTarget, forms } } = controller;
  const unpaid = recoverTarget ? sumMoney([recoverTarget.total_receivable, `-${recoverTarget.paid_amount}`]) : "0.00";
  return (
    <InstallmentActionModal
      title={recoverTarget ? `逾期回收 · ${recoverTarget.inst_no}` : "逾期回收"}
      open={Boolean(recoverTarget)}
      controller={controller}
      contract={recoverTarget}
      scope="INSTRECOVER"
      form={forms.recover}
      onFinish={submitRecover}
      permission="installment.recover"
      submitLabel="确认回收"
      intro={
        <Typography.Paragraph type="secondary">
          回收成本为账号估值，不产生现金流水。确认后原合约结案，生成新库存订单；回收估值不抵减坏账。
        </Typography.Paragraph>
      }
      testIdSuffix="installment-recover"
    >
      <ActionDate
        hidden name="occurred_on"
        label="回收日期"
        rules={[{ required: true }]}
      />
      <CfgItem name="recovery_cost" label="回收成本" extra={<span className="recovery-estimate">预计登记坏账 <MoneyText yuan strong value={compareMoney(unpaid, "0") === 1 ? unpaid : "0.00"} /></span>} alwaysActive rules={[{ required: true, message: "请填写回收成本" }, { pattern: /^\d+(?:\.\d{1,2})?$/, message: "请输入非负金额，最多两位小数" }]}>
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
  const { submitDeliver, modal: { deliverTarget, forms } } = controller;
  return (
    <InstallmentActionModal
      title={deliverTarget ? `换绑交付 · ${deliverTarget.inst_no}` : "换绑交付"}
      open={Boolean(deliverTarget)}
      controller={controller}
      contract={deliverTarget}
      scope="INSTDELIVER"
      form={forms.deliver}
      onFinish={submitDeliver}
      permission="order.event.post"
      submitLabel="确认交付"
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
      <ActionDate
        hidden name="delivered_on"
        label="换绑日期"
        rules={[{ required: true }]}
      />
      {!mobile && <EvidenceImagesField {...proof} compactUpload />}
      <CfgItem name="delivery_note" label="换绑说明">
        <Input.TextArea rows={2} />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function CancelModal({ controller }: { controller: ContractTableController }) {
  const mobile = useH5Viewport();
  const { submitCancel, modal: { cancelTarget, forms } } = controller;
  const refund = Form.useWatch("refund_amount", forms.cancel);
  const hasRefund = compareMoney(String(refund ?? ""), "0") === 1;
  return (
    <InstallmentActionModal
      title={cancelTarget ? `退款登记 · ${cancelTarget.inst_no}` : "退款登记"}
      open={Boolean(cancelTarget)}
      controller={controller}
      contract={cancelTarget}
      scope="INSTCANCEL"
      form={forms.cancel}
      onFinish={submitCancel}
      permission={controller.refundPostingPermission}
      danger
      submitLabel={installmentCancelLabel(refund)}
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
      <ActionDate
        hidden name="cancelled_on"
        label="取消日期"
        rules={[{ required: true }]}
      />
      <CfgItem name="reason" label="取消原因" rules={[{ required: true }]}>
        <Input.TextArea rows={3} placeholder="请输入退款及取消原因" />
      </CfgItem>
    </InstallmentActionModal>
  );
}

export function DefaultModal({ controller }: { controller: ContractTableController }) {
  const { submitDefault, modal: { defaultTarget, forms } } = controller;
  return (
    <InstallmentActionModal
      title={defaultTarget ? `登记违约 · ${defaultTarget.inst_no}` : "登记违约"}
      open={Boolean(defaultTarget)}
      controller={controller}
      contract={defaultTarget}
      scope="INSTDEFAULT"
      form={forms.default}
      onFinish={submitDefault}
      permission="installment.default"
      danger
      submitLabel="确认登记违约"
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
