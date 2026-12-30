import { OpeningStatus, useOpeningWait } from "@/shared/ui/modals/ModalLoading";
import { CloseCircleOutlined, SwapOutlined } from "@ant-design/icons";
import { Alert, Form, Input } from "antd";
import { type ReactNode } from "react";
import { LeadActionSummary } from "./LeadActionSummary";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ErrorBanner, InlineError, PermissionButton, Select } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary } from "../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { LeadOrderConfirmation, LeadOrderField } from "./LeadOrderField";
import { useCustomerLeadActions } from "./useCustomerLeadActions";

export function LeadResolutionModals({ actions, mobile, employees, employeesReady, employeeBanner }: {
  actions: ReturnType<typeof useCustomerLeadActions>;
  mobile: boolean;
  employees: ReturnType<typeof useEmployeeOptions>["activeEmployees"];
  employeesReady: boolean;
  employeeBanner: ReactNode;
}) {
  const {
    closeFormId, convertFormId, convertCustomerSearch, closeTarget, setCloseTarget, convertTarget,
    setConvertTarget, closeConfig, convertConfig, closeLabels, convertLabels, countExtra, write,
    confirmationOrder, closeForm, convertForm, closeLead, convertLead
  } = actions;
  const closeExtraCount = countExtra(closeConfig.config);
  const convertExtraCount = countExtra(convertConfig.config);
  const closeActions = (
    <CompactActions divider={!mobile} cancelDisabled={write.pending}>
      <PermissionButton permission="lead.close" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={closeFormId} loading={write.pending} disabled={!employeesReady}>确认关闭</PermissionButton>
    </CompactActions>
  );

  const convertActions = (
    <CompactActions divider={!mobile} cancelDisabled={write.pending}>
      <PermissionButton permission="lead.convert" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={convertFormId} loading={write.pending} disabled={!employeesReady}>{confirmationOrder ? "确认跨客户转单" : "确认转单"}</PermissionButton>
    </CompactActions>
  );
  const cancelConversion = () => { if (write.isPending()) return; write.clearError(); convertCustomerSearch.close(); convertForm.resetFields(); setConvertTarget(null); };
  const waiting = useOpeningWait(convertTarget ? String(convertTarget.id) : undefined,
    !convertConfig.ready && !convertConfig.error, "LEADCONVERT");
  if (waiting) return <OpeningStatus title="需求转单" onCancel={cancelConversion} />;
  return <>
    {closeTarget ? <BusinessRegistrationModal
      centered={!mobile} width={mobile || closeExtraCount ? undefined : 600}
      desktopMinWidth={900}
      h5FormCards
      desktopPresentation={{ icon: <CloseCircleOutlined aria-hidden /> }}
      wrapClassName={mobile ? "customer-form-modal registration-design" : "customer-form-modal registration-design lead-action-modal"}
      cancelButtonProps={{ disabled: write.pending }}
      title="关闭客户需求" fieldCount={2 + closeExtraCount} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (write.isPending()) return; write.clearError(); closeForm.resetFields(); setCloseTarget(null); }}
      footer={!mobile && closeConfig.ready ? closeActions : null}
      formProps={{
        disabled: write.pending,
        id: closeFormId,
        scope: "LEADCLOSE",
        form: closeForm,
        onFinish: closeLead,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {employeeBanner}
          <LeadActionSummary mobile={mobile} lead={closeTarget} />
          <FieldConfigBoundary scope="LEADCLOSE" state={closeConfig} labels={closeLabels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <BusinessRegistrationSection title="关闭信息" h5Icon={<CloseCircleOutlined />} h5Submit={!closeExtraCount && closeActions}>
      <CfgItem name="reason" label="关闭原因" rules={[{ required: true, whitespace: true, message: "请输入关闭原因" }]}><Input.TextArea rows={3} /></CfgItem>
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-close" afterFields={mobile && closeActions} />
    </BusinessRegistrationModal> : null}
    {convertTarget ? <BusinessRegistrationModal
      centered={!mobile} desktopMinWidth={900}
      h5FormCards
      desktopPresentation={{ icon: <SwapOutlined aria-hidden /> }}
      wrapClassName={mobile ? "customer-form-modal registration-design" : "customer-form-modal registration-design lead-action-modal"}
      cancelButtonProps={{ disabled: write.pending }}
      title="需求转单" fieldCount={2 + Number(Boolean(confirmationOrder)) + Number(!convertTarget.customer_id) + convertExtraCount} open
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={cancelConversion}
      footer={!mobile && convertConfig.ready ? convertActions : null}
      formProps={{
        disabled: write.pending,
        id: convertFormId,
        scope: "LEADCONVERT",
        form: convertForm,
        initialValues: { order_id: convertTarget.converted_order_no ?? undefined },
        onFinish: convertLead,
        onValuesChange: (changes) => {
          if ("order_id" in changes || "convert_customer_id" in changes) { write.clearError(); convertForm.setFieldValue("confirm_cross", false); }
        },
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {employeeBanner}
          <ErrorBanner error={convertCustomerSearch.error} onRetry={convertCustomerSearch.retry} retrying={convertCustomerSearch.loading} />
          <LeadActionSummary mobile={mobile} lead={convertTarget} />
          {convertTarget.converted_order_no && convertTarget.converted_order_cancelled &&
            <Alert type="warning" showIcon message={`原关联订单 ${convertTarget.converted_order_no} 已取消，请选择其他订单。`} />}
          <FieldConfigBoundary scope="LEADCONVERT" state={convertConfig} labels={convertLabels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <BusinessRegistrationSection title="转单信息" h5Icon={<SwapOutlined />} h5Submit={!convertExtraCount && convertActions}>
      {!convertTarget.customer_id && <Form.Item name="convert_customer_id" label="补充客户" rules={[{ required: true, message: "请选择本单客户后再转单" }]}>
        <Select labelInValue showSearch placeholder="输入客户编号、姓名或联系方式搜索" filterOption={false} loading={convertCustomerSearch.loading} onSearch={convertCustomerSearch.schedule}
          options={convertCustomerSearch.customers.map((customer) => ({ value: customer.id, label: `${customer.customer_no} · ${customer.display_name}` }))} />
      </Form.Item>}
      <LeadOrderField key={convertTarget.id} lead={convertTarget} />
      {confirmationOrder && <LeadOrderConfirmation lead={convertTarget} orderNo={confirmationOrder}
        customer={convertForm.getFieldValue("convert_customer_id")?.label} />}
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationSection>
      <CustomFieldSection testIdSuffix="lead-convert" afterFields={mobile && convertActions} />
    </BusinessRegistrationModal> : null}
  </>;
}
