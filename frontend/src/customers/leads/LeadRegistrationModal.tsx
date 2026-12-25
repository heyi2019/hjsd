import { EditOutlined, FileAddOutlined, ProfileOutlined } from "@ant-design/icons";
import { Checkbox, Form, Input } from "antd";
import { useEffect, type ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CustomerField } from "@/shared/forms/party-input/CustomerField";
import { ResponsibleEmployeeSelect } from "@/shared/forms/ResponsibleEmployeeSelect";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { CustomFieldSection } from "@/shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus } from "@/shared/forms/configurable-field/context";
import type { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import type { useOptionSetResource } from "@/shared/lib/optionSets";
import { moneyRules } from "@/shared/lib/validators";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, MoneyInput, PermissionButton, Select } from "@/shared/ui";
import type { Customer } from "@/shared/api/types/customers";
import { LeadOrderField } from "./LeadOrderField";
import type { useCustomerLeadActions } from "./useCustomerLeadActions";

export function LeadRegistrationModal({ actions, employees, employeesReady, employeeBanner, leadTypes, customer, onDismiss }: {
  actions: ReturnType<typeof useCustomerLeadActions>;
  employees: ReturnType<typeof useEmployeeOptions>["activeEmployees"];
  employeesReady: boolean;
  employeeBanner: ReactNode;
  leadTypes: ReturnType<typeof useOptionSetResource>;
  customer?: Customer;
  onDismiss?: () => void;
}) {
  const mobile = useH5Viewport();
  const leadTypesReady = Boolean(leadTypes.options?.some(option => !option.disabled));
  const { createFormId, customerSearch, createOpen, setCreateOpen, editTarget, config, configReady, configError,
    retryConfig, activeExtraCount, leadTypesUsable, write, editConfirmationOrder, createForm, createLead } = actions;
  useEffect(() => {
    if (!createOpen || createForm.isFieldTouched("request_type") || createForm.getFieldValue("request_type") !== undefined) return;
    const defaultType = leadTypes.options?.find((option) => option.is_default && !option.disabled);
    if (defaultType) createForm.setFieldValue("request_type", defaultType.value);
  }, [createOpen, createForm, leadTypes.options]);

  const createAction = (
    <PermissionButton permission={editTarget ? "lead.update" : "lead.create"} type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={createFormId} loading={write.pending} disabled={customerSearch.loading || !configReady || !employeesReady || !leadTypesUsable}>{editTarget ? "保存资料" : "创建需求"}</PermissionButton>
  );

  return <BusinessRegistrationModal
        desktopMinWidth={900}
      h5FormCards h5Sheet="adaptive"
      desktopPresentation={{ icon: editTarget ? <EditOutlined aria-hidden /> : <FileAddOutlined aria-hidden />, addCancel: true }}
      cancelButtonProps={{ disabled: write.pending }}
      wrapClassName="customer-form-modal registration-design"
      title={editTarget ? editTarget.status === "OPEN" ? "补充需求资料" : "编辑客户需求" : "新增客户需求"}
      fieldCount={6 + activeExtraCount}
      open={createOpen}
      closable={!write.pending}
      maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; customerSearch.close(); write.clearError(); createForm.resetFields(); setCreateOpen(false); onDismiss?.(); }}
      footer={mobile ? null : createAction}
      formProps={{
        id: createFormId,
        scope: "LEAD",
        form: createForm,
        onFinish: createLead,
        disabled: write.pending,
        onValuesChange: (changes) => { if ("order_id" in changes || "customer_id" in changes || "customer_input" in changes) { write.clearError(); createForm.setFieldValue("confirm_cross", false); } },
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {employeeBanner}
          <ErrorBanner error={leadTypes.error} onRetry={leadTypes.retry} retrying={leadTypes.loading} />
          <ErrorBanner error={customerSearch.error} onRetry={customerSearch.retry} retrying={customerSearch.loading} />
          <FieldConfigContext.Provider value={config}>
            {registrationForm}
          </FieldConfigContext.Provider>
        </>
      )}
    >
      <FieldConfigStatus scope="LEAD" ready={configReady} error={configError} retry={retryConfig} />
      <BusinessRegistrationSection title="需求信息" h5Icon={<ProfileOutlined />} h5Submit={!activeExtraCount && createAction}>
      {customer ? <Form.Item label="客户">{customer.customer_no} {customer.display_name}</Form.Item> : <CustomerField permission="customer.create" required alwaysActive={Boolean(editTarget && !editTarget.customer_id)} selectedId={editTarget?.customer_id} selectedLabel={editTarget?.customer_display_name} />}
      <CfgItem name="request_type" label="需求类型" alwaysActive={Boolean(editTarget && !editTarget.request_type)} rules={[{ required: true, message: "请选择需求类型" }]}><Select options={leadTypes.options ?? []} loading={leadTypes.loading} disabled={!leadTypesReady || write.pending} /></CfgItem>
      <CfgItem name="budget" label="预算" rules={moneyRules("预算")}><MoneyInput /></CfgItem>
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      {editTarget?.status === "CONVERTED" && <LeadOrderField key={editTarget.id} lead={editTarget} optional />}
      {editConfirmationOrder && <Form.Item name="confirm_cross" valuePropName="checked" preserve={false} className="business-registration-section__field--full"
        rules={[{ validator: async (_, checked) => { if (!checked) throw new Error("请先核对并勾选跨客户转单确认"); } }]}>
        <Checkbox>已核对，确认关联其他客户的订单 {editConfirmationOrder}</Checkbox>
      </Form.Item>}
      <CfgItem name="target" label="需求目标" className="business-registration-section__field--full" alwaysActive={Boolean(editTarget && !editTarget.target)} rules={[{ required: true, whitespace: true, message: "请输入需求目标" }]}><Input.TextArea rows={3} /></CfgItem>
      <CfgItem name="note" fixedLabel="需求备注" className="business-registration-section__field--full"><Input.TextArea rows={2} /></CfgItem>
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-create" afterFields={mobile && createAction} />
    </BusinessRegistrationModal>;
}
