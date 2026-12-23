import { depositPermission } from "./depositPermission";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { Form, Input } from "antd";
import { useEffect, useRef } from "react";
import { DateField, MoneyInput, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today } from "../../shared/lib/format";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { FundsActionModal, poolOptions } from "../shared/FundsActionModal";
import { CounterpartyField } from "../../shared/forms/party-input/CounterpartyField";
import { CustomerField } from "../../shared/forms/party-input/CustomerField";
import { DepositSourceOrderField } from "./DepositSourceOrderField";
import { ParticipantChoice, useParticipantChoice } from "../../shared/forms/ParticipantChoice";
import { EvidenceImagesField } from "../../business/shared/forms/EvidenceImagesField";

export function DepositModal({ ctrl }: { ctrl: Pick<FinancePageController, "depositOpen" | "depositEditTarget" | "closeDeposit" | "depositForm" | "submitDeposit" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady"> }) {
  const { depositOpen, depositEditTarget, closeDeposit, depositForm, submitDeposit, write, pools, employees } = ctrl;
  const mobile = useH5Viewport();
  const { can } = useSession();
  const initialLedger = can("deposit.post") ? "BUSINESS" : "STUDIO";
  const ledger = Form.useWatch("ledger_type", depositForm) ?? depositEditTarget?.ledger_type ?? initialLedger;
  const allowLink = !depositEditTarget || depositEditTarget.counterparty_id != null || (can(depositPermission("link", depositEditTarget?.ledger_type)) && can("counterparty.read"));
  const permission = depositPermission(depositEditTarget ? "update" : "post", ledger);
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
  const businessDeposit = ledger === "BUSINESS";
  const mode = Form.useWatch("counterparty_mode", depositForm);
  const draft = Form.useWatch("counterparty_input", depositForm);
  const customerMode = Form.useWatch("customer_mode", depositForm);
  const customerDraft = Form.useWatch("customer_input", depositForm);
  const choice = useParticipantChoice(depositOpen ? JSON.stringify([depositEditTarget?.id, mode, draft?.display_name, draft?.type, draft?.source]) : null);
  const customerChoice = useParticipantChoice(depositOpen ? JSON.stringify([depositEditTarget?.id, customerMode, customerDraft?.display_name, customerDraft?.source]) : null);
  const polished = !mobile && !depositEditTarget;
  const expectedReleaseField = <CfgItem name="expected_release_on" label="预计释放日期"
    getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
    <DateField />
  </CfgItem>;
  const noteField = <CfgItem name="note" label="说明" className="deposit-modal__note">
    <Input />
  </CfgItem>;
  return (
    <FundsActionModal h5FormCards
      proofField={!depositEditTarget && <EvidenceImagesField name="proof_images" title="押金凭证" wideUpload ocrAmountField="amount" />}
      title={depositEditTarget ? "编辑押金占用" : "新增押金占用"} fieldCount={10} wrapClassName="deposit-modal"
      desktopPolish={polished ? {} : undefined} afterOperator={polished && noteField}
      open={depositOpen} onCancel={closeDeposit}
      scope="FUNDDEPOSIT" form={depositForm} onFinish={(values) => submitDeposit(values, choice, customerChoice)}
      submitDisabled={choice.needsChoice || customerChoice.needsChoice}
      intro={<><ParticipantChoice choice={choice} counterpartyLabel="合作方" disabled={write.pending} /><ParticipantChoice choice={customerChoice} disabled={write.pending} /></>}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["pool_id"] }}
      initialValues={{ paid_on: today(), ledger_type: initialLedger }}
      write={write} permission={permission} submitLabel={depositEditTarget ? "保存修改" : mobile ? "提交" : "确认占用"}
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
        ].filter(item => can(depositPermission(depositEditTarget ? "update" : "post", item.value)))} />
      </Form.Item>
      <CfgItem name="amount" label="占用金额" rules={requiredPositiveMoneyRules("占用金额")}>
        <MoneyInput prefix={polished ? "¥" : undefined} suffix={polished ? "" : undefined} />
      </CfgItem>
      {polished && expectedReleaseField}
      {depositOpen && allowLink && <CounterpartyField permission={permission} requiredMessage="工作室运营押金必须选择合作方" key={depositEditTarget?.id ?? "create"} required={!businessDeposit} selectedId={depositEditTarget?.counterparty_id} selectedLabel={depositEditTarget?.counterparty_no ?? undefined} />}
      {depositOpen && <CustomerField permission={permission} key={`customer-${depositEditTarget?.id ?? "create"}`} selectedId={depositEditTarget?.customer_id} selectedLabel={[depositEditTarget?.customer_no, depositEditTarget?.customer_name].filter(Boolean).join(" · ")} />}
      {depositOpen && businessDeposit && <DepositSourceOrderField key={`source-order-${depositEditTarget?.id ?? "create"}`} />}
      <CfgItem hidden name="paid_on" label="占用日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
        <DateField />
      </CfgItem>
      {!polished && expectedReleaseField}
      {!polished && noteField}
    </FundsActionModal>
  );
}
