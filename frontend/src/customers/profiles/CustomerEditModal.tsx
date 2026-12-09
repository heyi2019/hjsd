import { useId } from "react";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { Form, Input, Select } from "antd";
import type { FormInstance } from "antd";
import type { Customer } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { hasOptionBehavior, useOptionSetResource } from "../../shared/lib/optionSets";
import { BusinessActionModal, BusinessRegistrationForm, ErrorBanner, InlineError, PermissionButton } from "../../shared/ui";

export function CustomerEditModal({
  editTarget,
  activeDefs,
  fieldConfigResource,
  editForm,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  editTarget: Customer | null;
  activeDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  editForm: FormInstance;
  error?: { message: string; code?: string } | null;
  pending?: boolean;
  onCancel: () => void;
  onSubmit: (values: Record<string, unknown>) => void;
}) {
  const mobile = useMobileViewport();
  const formId = useId();
  const sources = useOptionSetResource("CUSTOMER_SOURCE");
  const sourceValue = Form.useWatch("source", editForm);
  const isOtherSource = hasOptionBehavior(sources.options, sourceValue, "OTHER");
  const saveAction = (
    <PermissionButton permission="customer.update" type="primary" htmlType="submit" form={formId} loading={pending} disabled={!fieldConfigResource.ready}>
      保存
    </PermissionButton>
  );
  return (
      <BusinessActionModal
        mobileCard
        wrapClassName="customer-form-modal"
        title={editTarget ? `编辑客户 · ${editTarget.customer_no}` : "编辑客户"}
        fieldCount={7 + activeDefs.length}
        open={Boolean(editTarget)}
        closable={!pending}
        maskClosable={!pending}
        onCancel={onCancel}
        footer={null}
        mobileFooterAction={saveAction}
        destroyOnHidden
      >
        <InlineError error={error} />
        <ErrorBanner error={fieldConfigResource.error} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} />
        <BusinessRegistrationForm
          id={formId}
          disabled={pending}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }}
          scope="CUSTOMER"
          form={editForm}
          colon={false}
          className="form-no-colon"
          onFinish={onSubmit}
          initialValues={
            editTarget
              ? {
                  ...editTarget.extra_values,
                  display_name: editTarget.display_name,
                  contact_name: editTarget.contact_name ?? "",
                  phone: editTarget.phone ?? "",
                  wechat: editTarget.wechat ?? "",
                  qq: editTarget.qq ?? "",
                  source: editTarget.source ?? undefined,
                  source_other: editTarget.source_other ?? "",
                  note: editTarget.note ?? "",
                }
              : undefined
          }
        >
          <Form.Item name="display_name" label="名字" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="source" label="客户来源" extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
            <Select
              placeholder="请选择客户来源"
              allowClear
              loading={sources.loading}
              disabled={sources.options === null}
              options={sources.options ?? []}
              onChange={(value) => {
                if (!hasOptionBehavior(sources.options, value, "OTHER")) {
                  editForm.setFieldValue("source_other", undefined);
                }
              }}
            />
          </Form.Item>
          {isOtherSource && (
            <Form.Item name="source_other" label="其他来源" rules={[{ required: true, whitespace: true, message: "请填写具体来源" }]}>
              <Input maxLength={128} placeholder="请填写具体来源" />
            </Form.Item>
          )}
          <Form.Item name="contact_name" label="联系人姓名">
            <Input />
          </Form.Item>
          <Form.Item name="phone" label="手机号">
            <Input />
          </Form.Item>
          <Form.Item name="wechat" label="微信号">
            <Input />
          </Form.Item>
          <Form.Item name="qq" label="QQ">
            <Input />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={3} />
          </Form.Item>
          {activeDefs.map((def) => (
            <CustomFormField key={def.field_key} def={def} flat showValueTitle />
          ))}
          {!mobile && saveAction}
        </BusinessRegistrationForm>
      </BusinessActionModal>
  );
}
