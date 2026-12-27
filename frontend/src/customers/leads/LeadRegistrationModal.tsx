import { StringDateField } from "@/shared/ui/DateField";
import { EditOutlined, FileAddOutlined, ProfileOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { useEffect, type ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CustomerField } from "@/shared/forms/party-input/CustomerField";
import { ResponsibleEmployeeSelect } from "@/shared/forms/ResponsibleEmployeeSelect";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { CustomFieldSection } from "@/shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus } from "@/shared/forms/configurable-field/context";
import type { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useOptionSetWithHistory, type useOptionSetResource } from "@/shared/lib/options/optionSets";
import { moneyRules } from "@/shared/lib/validators";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, MoneyInput, PermissionButton, Select } from "@/shared/ui";
import type { Customer } from "@/shared/api/types/customers";
import { LeadOrderConfirmation, LeadOrderField, LeadOrderReference } from "./LeadOrderField";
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
    retryConfig, activeExtraCount, leadTypesUsable, write, editConfirmationOrder, createForm, createLead,
    canPickCustomer, canChangeOrder, missingRequiredCustomer } = actions;
  const typeHistory = useOptionSetWithHistory("LEAD_TYPE", Boolean(editTarget?.request_type));
  const typeOptions = typeHistory?.filter(item => !item.disabled || item.value === editTarget?.request_type)
    ?? leadTypes.options ?? [];
  const clearConfirmation = () => {
    if (!editConfirmationOrder) return;
    write.clearError();
    createForm.setFieldValue("confirm_cross", false);
  };
  useEffect(() => {
    if (!createOpen || createForm.isFieldTouched("request_type") || createForm.getFieldValue("request_type") !== undefined) return;
    const defaultType = leadTypes.options?.find((option) => option.is_default && !option.disabled);
    if (defaultType) createForm.setFieldValue("request_type", defaultType.value);
  }, [createOpen, createForm, leadTypes.options]);

  const createAction = (
    <PermissionButton permission={editTarget ? "lead.update" : "lead.create"} type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={createFormId} loading={write.pending} disabled={missingRequiredCustomer || customerSearch.loading || !configReady || !employeesReady || !leadTypesUsable}>{editTarget ? "保存资料" : "创建需求"}</PermissionButton>
  );

  return <BusinessRegistrationModal
        desktopMinWidth={900}
      h5FormCards h5Sheet="adaptive"
      desktopPresentation={{ icon: editTarget ? <EditOutlined aria-hidden /> : <FileAddOutlined aria-hidden />, addCancel: true }}
      cancelButtonProps={{ disabled: write.pending }}
      wrapClassName={mobile || editTarget ? "customer-form-modal registration-design" : "customer-form-modal registration-design lead-create-modal"}
      title={editTarget ? editTarget.status === "OPEN" && (!editTarget.customer_id || !editTarget.request_type || !editTarget.target) ? "补充需求资料" : "编辑客户需求" : "新增客户需求"}
      fieldCount={8 + activeExtraCount + Number(canChangeOrder) + Number(Boolean(editTarget?.converted_order_no)) + Number(Boolean(editConfirmationOrder))}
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
        onValuesChange: (changes) => { actions.resetDraft(); if ("order_id" in changes || "customer_id" in changes || "customer_input" in changes) clearConfirmation(); },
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
      {customer ? <Form.Item label="客户">{customer.customer_no} {customer.display_name}</Form.Item>
        : canPickCustomer ? <CustomerField permission="customer.create" required alwaysActive={Boolean(editTarget && !editTarget.customer_id)}
            selectedId={editTarget?.customer_id} selectedLabel={editTarget?.customer_display_name} onInteraction={clearConfirmation} />
        : <Form.Item label="客户">{editTarget?.customer_display_name || (editTarget?.customer_id ? "已关联客户" : "无客户档案查看权限，无法选择客户")}</Form.Item>}
      {canPickCustomer && editTarget?.customer_disabled && <Form.Item name="correction_reason" label="更正原因">
        <Input maxLength={500} placeholder="原客户已拉黑，仅关联错误时填写" />
      </Form.Item>}
      <CfgItem name="request_type" label="需求类型" alwaysActive={Boolean(editTarget && !editTarget.request_type)} rules={[{ required: true, message: "请选择需求类型" }]}><Select options={typeOptions} loading={leadTypes.loading} disabled={!leadTypesReady || write.pending} /></CfgItem>
      <CfgItem name="budget" label="预算" rules={moneyRules("预算")}><MoneyInput /></CfgItem>
      {/* 跟进安排是系统字段，历史同名自定义字段仍在 form_extra 中独立编辑。 */}
      <Form.Item name="followup_user_id" label="跟进人">
        <Select allowClear showSearch optionFilterProp="label" placeholder="选择跟进员工" options={[
          ...employees.map(employee => ({ value: employee.id, label: employee.display_name })),
          ...(editTarget?.followup_user_id && !employees.some(employee => employee.id === editTarget.followup_user_id)
            ? [{ value: editTarget.followup_user_id, label: editTarget.followup_user_name || "历史跟进人", disabled: true }] : []),
        ]} />
      </Form.Item>
      <Form.Item name="next_followup_date" label="下次跟进日期"><StringDateField /></Form.Item>
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      {editTarget?.converted_order_no && <Form.Item label="原关联订单"><LeadOrderReference lead={editTarget} /></Form.Item>}
      {canChangeOrder && editTarget && <LeadOrderField key={editTarget.id} lead={editTarget} optional />}
      {editConfirmationOrder && editTarget && <LeadOrderConfirmation lead={editTarget} orderNo={editConfirmationOrder}
        customer={createForm.getFieldValue("customer_mode") === "new" ? createForm.getFieldValue(["customer_input", "display_name"]) : createForm.getFieldValue("customer_selected_name")} />}
      <CfgItem name="target" label="需求目标" className="business-registration-section__field--full" alwaysActive={Boolean(editTarget && !editTarget.target)} rules={[{ required: true, whitespace: true, message: "请输入需求目标" }]}><Input.TextArea rows={3} /></CfgItem>
      <CfgItem name="note" fixedLabel="需求备注" className="business-registration-section__field--full"><Input.TextArea rows={2} /></CfgItem>
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-create" afterFields={mobile && createAction} />
    </BusinessRegistrationModal>;
}
