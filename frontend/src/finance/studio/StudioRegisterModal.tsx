import { AccountBookOutlined, EditOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useId } from "react";
import { countCustomFields } from "@/shared/lib/formExtra";
import { Input, Segmented } from "antd";
import { poolOptions } from "../shared/poolOptions";
import type { Pool } from "../../shared/api/types/finance";
import type { OptionItem } from "../../shared/api/types/common";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import { DateField, BusinessRegistrationModal, BusinessRegistrationSection, InlineError, MoneyInput, PermissionButton, Select } from "../../shared/ui";
import { useOpenVersion } from "../../shared/hooks/useOpenVersion";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { CashflowProof } from "../shared/ProofGallery";
import { FundEvidenceField } from "../../business/shared/forms/EvidenceImagesField";
import { EmployeeDirectoryError } from "../shared/EmployeeDirectoryError";
import type { useStudioActions } from "./useStudioActions";
import { WithdrawalSummary } from "./WithdrawalSummary";
import "./StudioExpensePanel.css";

/** 收支两项固定：支出 / 收入属于资金流水的语义约束，不交给表单字段配置改写。 */
const DIRECTION_OPTIONS = [
  { value: "OUT", label: "支出" },
  { value: "IN", label: "收入" },
];

export function StudioRegisterModal({ pools, expenseItems, incomeItems, actions, fundsReady = true, onClose, initialValues, capital }: {
  pools: Pool[]; expenseItems: OptionItem[]; incomeItems: OptionItem[]; actions: ReturnType<typeof useStudioActions>;
  capital?: "投资款" | "利润提取"; fundsReady?: boolean; onClose?: () => void; initialValues?: Record<string, unknown>;
}) {
  const mobile = useH5Viewport();
  const { registerOpen, editTarget, registerDirection, setRegisterDirection, registerForm, write, submitRegister, closeRegister } = actions;
  const fixedCategory = capital ?? (editTarget?.category === "投资款" || editTarget?.category === "利润提取" ? editTarget.category : undefined);
  const options = fixedCategory ? [{ value: fixedCategory, label: fixedCategory }]
    : (registerDirection === "OUT" ? expenseItems : incomeItems).filter(item => !["投资款", "利润提取"].includes(item.value));
  const actionIcon = editTarget ? <EditOutlined aria-hidden /> : <AccountBookOutlined aria-hidden />;
  const formId = useId();
  const { activeEmployees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(registerOpen);
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const registerVersion = useOpenVersion(registerOpen);
  const fieldConfig = useOrderFormConfig(registerOpen ? "STUDIOEXP" : undefined);
  const { labels } = useOrderFormSectionLabels(registerOpen ? "STUDIOEXP" : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const operatorField = <ResponsibleEmployeeSelect key={registerVersion} name="operator_user_ids" label="操作人" employees={activeEmployees} />;
  const proofField = editTarget ? <CashflowProof key={editTarget.flow_no} number={editTarget.flow_no} studio editable /> : <FundEvidenceField title="支付凭证" amountField="amount" useFormLabel />;
  const separateOperator = Boolean(capital && customFieldCount);
  const submitButton = (
    <PermissionButton permission={editTarget ? "studio.update" : capital === "投资款" ? "studio.invest" : capital === "利润提取" ? "studio.withdraw" : "studio.create"} type="primary" htmlType="submit" form={formId}
      className={mobile ? "h5-form-submit" : undefined}
      loading={write.pending} disabled={!fieldConfig.ready || !employeesReady || !fundsReady}>
      {editTarget ? "保存修改" : "登记入账"}
    </PermissionButton>
  );
  const inlineSubmit = mobile && submitButton;
  return (
      <BusinessRegistrationModal
        desktopMinWidth={900}
        h5FormCards
        desktopPresentation={{ icon: actionIcon, addCancel: true }}
        fieldCount={8 + customFieldCount}
        wrapClassName="studio-ledger-modal registration-design"
        title={editTarget ? `编辑${fixedCategory ?? "工作室收支"}` : capital === "投资款" ? "注资" : capital ?? "工作室收支登记"}
        open={registerOpen}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={() => { if (!write.isPending()) { closeRegister(); onClose?.(); } }}
        cancelButtonProps={{ disabled: write.pending }}
        footer={!mobile ? submitButton : null}
        formProps={{
          id: formId,
          className: mobile ? "studio-ledger-form" : undefined,
          labelAlign: "right",
          labelCol: { flex: "76px" },
          scope: "STUDIOEXP",
          form: registerForm,
          initialValues,
          disabled: write.pending,
          onFinish: (values) => { if (fieldConfig.ready && employeesReady) void submitRegister(values); },
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={write.error} />
            <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} />
            {registerOpen && fixedCategory === "利润提取" && (
              <WithdrawalSummary form={registerForm} flowId={editTarget?.id} writeError={write.error} />
            )}
            {registrationForm}
          </>
        )}
      >
        <FieldConfigBoundary scope="STUDIOEXP" state={fieldConfig} labels={labels} keepMounted>
        <BusinessRegistrationSection title="收支信息" h5Icon={actionIcon} h5Submit={!customFieldCount && inlineSubmit}>
        <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true, message: "请选择资金账户" }]}>
          <Select
            options={poolOptions(pools)}
          />
        </CfgItem>
        <CfgItem hidden name="occurred_on" label="日期" rules={[{ required: true, message: "请输入日期" }]}>
          <DateField format="YYYY-MM-DD" />
        </CfgItem>
        <CfgItem name="direction" label="收支" rules={[{ required: true, message: "请选择收支" }]}>
          {/* 两项互斥且高频：分段控件一步可选，比「点开下拉再选」少一次点击 */}
          <Segmented
            block
            disabled={Boolean(fixedCategory) || write.pending}
            options={DIRECTION_OPTIONS}
            onChange={(value) => {
              setRegisterDirection(String(value));
              const options = value === "OUT" ? expenseItems : incomeItems;
              registerForm.setFieldValue("category", options.find((item) => item.is_default && !item.disabled)?.value);
            }}
          />
        </CfgItem>
        <CfgItem name="category" label="科目" rules={[{ required: true, message: "请选择科目" }]}>
          <Select
            disabled={Boolean(fixedCategory)} options={options}
            placeholder="请选择科目"
          />
        </CfgItem>
        <CfgItem name="amount" label="金额" rules={requiredPositiveMoneyRules("金额")}>
          <MoneyInput placeholder="0.00" />
        </CfgItem>
        <CfgItem name="note" label="备注">
          <Input.TextArea rows={2} />
        </CfgItem>
        {!separateOperator && operatorField}
        {proofField}
        </BusinessRegistrationSection>
        <CustomFieldSections testIdSuffix="studio-expense" afterFields={!separateOperator && inlineSubmit} />
        {separateOperator && <BusinessRegistrationSection title="经办信息" h5Submit={inlineSubmit}>
          {operatorField}
        </BusinessRegistrationSection>}
        </FieldConfigBoundary>
      </BusinessRegistrationModal>
  );
}
