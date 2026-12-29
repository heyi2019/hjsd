import { useContext, type ReactNode } from "react";
import { H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { PercentageOutlined } from "@ant-design/icons";
import { PaymentPoolSelect, type usePaymentPools } from "../PaymentPoolField";
import { Radio } from "antd";
import type { FormInstance } from "antd";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { requiredPositiveMoneyRules } from "../../../shared/lib/validators";
import { BusinessRegistrationForm, BusinessRegistrationSection, MoneyInput } from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext } from "../../../shared/forms/configurable-field/context";
import type { useOrderFormConfig } from "../../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { FundEvidenceField } from "../forms/EvidenceImagesField";

export type RebateKind = "BUY" | "SELL";
export type RebateValues = {
  rebate_type?: RebateKind;
  amount?: string;
  pool_id: number;
  collected_on?: string;
  operator_user_ids?: number[];
  form_extra?: Record<string, unknown>;
  proof_images?: string[];
};

export function RebateRegistrationForm({ pools, submitButton, hasCustomFields, config, configReady, configError, retryConfig, form, formId, rebateOptions, availableKinds, unavailableMessage, employees, labels, onSubmit, submitting, onChange }: {
  pools: ReturnType<typeof usePaymentPools>;
  submitButton: ReactNode;
  hasCustomFields: boolean;
  onChange: () => void;
  config: ReturnType<typeof useOrderFormConfig>["config"];
  configReady: boolean;
  configError: ReturnType<typeof useOrderFormConfig>["error"];
  retryConfig: () => void;
  form: FormInstance<RebateValues>;
  formId: string;
  rebateOptions: { value: string; label: string; disabled: boolean }[];
  availableKinds: RebateKind[];
  unavailableMessage: string;
  employees: EmployeeOption[];
  labels: Record<string, string>;
  onSubmit: (values: RebateValues) => void | Promise<void>;
  submitting: boolean;
}) {
  const cards = useContext(H5FormCardsContext);
  const typeField = (
    <CfgItem
      name="rebate_type"
      className={cards ? "ui-wrap-form-labels" : "rebate-kind"}
      label="返点类型"
      rules={[{ required: true, message: "请选择一种返点类型" }]}
    >
      <Radio.Group
        optionType="button"
        aria-label="返点类型"
        className={cards ? "h5-form-choice" : undefined}
        options={rebateOptions}
        onChange={(event) => {
          const kind = event.target.value as RebateKind;
          form.setFieldsValue({ rebate_type: kind });
        }}
      />
    </CfgItem>
  );
  return (
  <FieldConfigContext.Provider value={config}>
    <BusinessRegistrationForm
      layout="horizontal"
      labelAlign="left"
      labelCol={{ flex: "108px" }}
      wrapperCol={{ flex: "auto" }}
      scope="INVREBATE"
      name={`rebate-create-${formId}`}
      form={form}
      disabled={submitting || !availableKinds.length}
      className="inventory-rebate-form ui-form-spaced"
      onFinish={onSubmit}
      onValuesChange={onChange}
    >
      <FieldConfigStatus scope="INVREBATE" ready={configReady} error={configError} retry={retryConfig} />
      <BusinessRegistrationSection title="返点信息" action={cards ? null : typeField} h5Icon={<PercentageOutlined />} h5Submit={!hasCustomFields && submitButton}>
      {cards && typeField}
      {!availableKinds.length ? <p className="muted">{unavailableMessage}</p> : null}
      <div className="rebate-core-fields ui-wrap-form-labels">
        <CfgItem
          name="amount"
          label="返点金额"
          rules={requiredPositiveMoneyRules("返点金额")}
        >
          <MoneyInput placeholder="请输入返点金额" />
        </CfgItem>
        <PaymentPoolSelect pools={pools} label="资金账户" />
        <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      </div>
      <FundEvidenceField title="返点凭证" amountField="amount" />
      </BusinessRegistrationSection>
      <SectionLabelsContext.Provider value={labels}><CustomFieldSections testIdSuffix="inventory-rebate" afterFields={submitButton} /></SectionLabelsContext.Provider>
    </BusinessRegistrationForm>
  </FieldConfigContext.Provider>
  );
}
