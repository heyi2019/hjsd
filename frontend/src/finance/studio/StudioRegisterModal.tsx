import { AccountBookOutlined, EditOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useId } from "react";
import { countCustomFields } from "@/shared/lib/formExtra";
import { Input, Segmented } from "antd";
import type { Pool } from "../../shared/api/types/finance";
import type { OptionItem } from "../../shared/api/types/common";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import { DateField, BusinessRegistrationModal, BusinessRegistrationSection, InlineError, MoneyInput, PermissionButton, Select } from "../../shared/ui";
import { useOpenVersion } from "../../shared/hooks/useOpenVersion";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { EmployeeDirectoryError } from "../EmployeeDirectoryError";
import type { useStudioActions } from "./useStudioActions";
import "./StudioExpensePanel.css";

/** 登记弹窗标题节点：图标砖 + 主副标题。
 * BusinessActionModal 只对字符串标题包拖拽 handle，传节点则由本节点自行承担（见 .studio-ledger-head 的 grab 光标）。 */
const REGISTER_TITLE = (
  <div className="studio-ledger-head">
    <span className="studio-ledger-head__icon" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 7h18M3 12h18M3 17h12" />
        <path d="M16 15l2 2 4-4" />
      </svg>
    </span>
    <span className="studio-ledger-head__text">
      <span className="studio-ledger-head__title">工作室收支登记</span>
      <span className="studio-ledger-head__sub">登记一笔收入或支出流水</span>
    </span>
  </div>
);

/** 收支两项固定：支出 / 收入属于资金流水的语义约束，不交给表单字段配置改写。 */
const DIRECTION_OPTIONS = [
  { value: "OUT", label: "支出" },
  { value: "IN", label: "收入" },
];

export function StudioRegisterModal({ pools, expenseItems, incomeItems, actions, fundsReady = true, onClose, initialValues }: {
  pools: Pool[]; expenseItems: OptionItem[]; incomeItems: OptionItem[]; actions: ReturnType<typeof useStudioActions>;
  fundsReady?: boolean; onClose?: () => void; initialValues?: Record<string, unknown>;
}) {
  const mobile = useH5Viewport();
  const formId = useId();
  const { registerOpen, editTarget, registerDirection, setRegisterDirection, registerForm, write, submitRegister, closeRegister } = actions;
  const { activeEmployees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions();
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const registerVersion = useOpenVersion(registerOpen);
  const fieldConfig = useOrderFormConfig(registerOpen ? "STUDIOEXP" : undefined);
  const { labels } = useOrderFormSectionLabels(registerOpen ? "STUDIOEXP" : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const submitButton = (
    <PermissionButton permission="deposit.post" type="primary" htmlType="submit" form={mobile ? undefined : formId}
      loading={write.pending} disabled={!employeesReady || !fundsReady}>
      {editTarget ? "保存修改" : "登记入账"}
    </PermissionButton>
  );
  return (
      <BusinessRegistrationModal
        h5Card
        desktopPresentation={{ icon: editTarget ? <EditOutlined aria-hidden /> : <AccountBookOutlined aria-hidden />, addCancel: true }}
        size={mobile ? "compact" : "full"}
        fieldCount={7 + customFieldCount}
        wrapClassName="studio-ledger-modal"
        title={editTarget ? "编辑工作室收支" : REGISTER_TITLE}
        open={registerOpen}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={() => { if (!write.isPending()) { closeRegister(); onClose?.(); } }}
        cancelButtonProps={{ disabled: write.pending }}
        footer={mobile ? null : submitButton}
        formProps={{
          id: mobile ? undefined : formId,
          className: mobile ? "studio-ledger-form" : undefined,
          labelAlign: "right",
          labelCol: { flex: "76px" },
          scope: "STUDIOEXP",
          form: registerForm,
          initialValues,
          disabled: write.pending,
          onFinish: (values) => { if (employeesReady) void submitRegister(values); },
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={write.error} />
            <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} />
            {registrationForm}
          </>
        )}
      >
        <FieldConfigContext.Provider value={fieldConfig.config}><SectionLabelsContext.Provider value={labels}>
        <FieldConfigStatus scope="STUDIOEXP" ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
        <BusinessRegistrationSection title="收支信息">
        <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true, message: "请选择资金账户" }]}>
          <Select
            options={pools.map((pool) => ({ value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" }))}
            placeholder="选择资金账户"
          />
        </CfgItem>
        <CfgItem name="occurred_on" label="日期" rules={[{ required: true, message: "请输入日期" }]}>
          <DateField format="YYYY-MM-DD" />
        </CfgItem>
        <CfgItem name="direction" label="收支" rules={[{ required: true, message: "请选择收支" }]}>
          {/* 两项互斥且高频：分段控件一步可选，比「点开下拉再选」少一次点击 */}
          <Segmented
            block
            disabled={write.pending}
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
            options={registerDirection === "OUT" ? expenseItems : incomeItems}
            placeholder="请选择科目"
          />
        </CfgItem>
        <CfgItem name="amount" label="金额" rules={requiredPositiveMoneyRules("金额")}>
          <MoneyInput placeholder="0.00" />
        </CfgItem>
        <CfgItem name="note" label="备注">
          <Input.TextArea rows={2} />
        </CfgItem>
        <ResponsibleEmployeeSelect key={registerVersion} name="operator_user_ids" label="操作人" employees={activeEmployees} />
        </BusinessRegistrationSection>
        <CustomFieldSections testIdSuffix="studio-expense" />
        {mobile && submitButton}
        </SectionLabelsContext.Provider></FieldConfigContext.Provider>
      </BusinessRegistrationModal>
  );
}
