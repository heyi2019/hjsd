import { Form, Input, Select, Typography } from "antd";
import type { FormInstance } from "antd";
import { useEffect, useRef } from "react";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, type useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { OrderFormField } from "../../shared/api/types/forms";
import { hasOptionBehavior, useOptionSetResource } from "../../shared/lib/optionSets";
import { BusinessActionModal, BusinessRegistrationForm, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton } from "../../shared/ui";

const CUSTOMER_CREATE_FORM_ID = "customer-create-form";

export function CustomerCreateModal({
  createOpen,
  activeDefs,
  fieldConfigResource,
  form,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  createOpen: boolean;
  activeDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  form: FormInstance;
  error?: { message: string; code?: string } | null;
  pending?: boolean;
  onCancel: () => void;
  onSubmit: (values: Record<string, unknown>) => void;
}) {
  const sources = useOptionSetResource("CUSTOMER_SOURCE");
  const sourceValue = Form.useWatch("source", form);
  const isOtherSource = hasOptionBehavior(sources.options, sourceValue, "OTHER");
  const initializedFields = useRef(new Set<string>());
  useEffect(() => {
    if (!createOpen) { initializedFields.current.clear(); return; }
    if (!fieldConfigResource.ready) return;
    for (const field of activeDefs) {
      if (initializedFields.current.has(field.field_key)) continue;
      initializedFields.current.add(field.field_key);
      const choice = field.options?.find((item) => item.is_default && !item.disabled);
      if (!choice || form.isFieldTouched(field.field_key) || form.getFieldValue(field.field_key) !== undefined) continue;
      if (field.field_type === "SELECT") form.setFieldValue(field.field_key, choice.value);
      if (field.field_type === "MULTI_SELECT") form.setFieldValue(field.field_key, [choice.value]);
    }
  }, [createOpen, activeDefs, fieldConfigResource.ready, form]);
  const createAction = (
    <PermissionButton permission="customer.create" type="primary" htmlType="submit" form={CUSTOMER_CREATE_FORM_ID} loading={pending} disabled={!fieldConfigResource.ready}>
      建档
    </PermissionButton>
  );
  return (
      <BusinessActionModal
        mobileCard
        title="新建客户"
        open={createOpen}
        closable={!pending}
        maskClosable={!pending}
        onCancel={() => onCancel()}
        wrapClassName="customer-create-modal customer-form-modal"
        fieldCount={6 + activeDefs.length}
        footer={createAction}
        mobileFooterAction={createAction}
      >
        <InlineError error={error} />
        <ErrorBanner error={fieldConfigResource.error} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} />
        <FieldConfigContext.Provider value={fieldConfigResource.config}>
          <BusinessRegistrationForm
            disabled={pending}
            id={CUSTOMER_CREATE_FORM_ID}
            layout="horizontal"
            labelAlign="left"
            labelCol={{ flex: "108px" }}
            wrapperCol={{ flex: "auto" }}
            scope="CUSTOMER"
            form={form}
            colon={false}
            className="form-no-colon customer-create-form"
            onFinish={onSubmit}
          >
            <BusinessRegistrationSection className="customer-create-section" title="客户信息">
              <CfgItem name="display_name" label="名字" rules={[{ required: true }] }>
                <Input />
              </CfgItem>
              <CfgItem name="source" label="客户来源" extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
                <Select
                  placeholder="请选择客户来源"
                  allowClear
                  loading={sources.loading}
                  disabled={sources.options === null}
                  options={sources.options ?? []}
                  onChange={(value) => {
                    if (!hasOptionBehavior(sources.options, value, "OTHER")) {
                      form.setFieldValue("source_other", undefined);
                    }
                  }}
                />
              </CfgItem>
              {isOtherSource && (
                <CfgItem name="source_other" label="其他来源" rules={[{ required: true, whitespace: true, message: "请填写具体来源" }]}>
                  <Input maxLength={128} placeholder="请填写具体来源" />
                </CfgItem>
              )}
              <CfgItem name="contact_name" label="联系人姓名">
                <Input />
              </CfgItem>
              <CfgItem name="phone" label="手机号">
                <Input />
              </CfgItem>
              <CfgItem name="wechat" label="微信号">
                <Input />
              </CfgItem>
              <CfgItem name="qq" label="QQ">
                <Input />
              </CfgItem>
              <CfgItem name="note" label="备注">
                <Input.TextArea rows={3} placeholder="选填：客户来源、偏好、注意事项等" />
              </CfgItem>
              {activeDefs.map((def) => (
                <CustomFormField key={def.field_key} def={def} flat />
              ))}
              <Typography.Paragraph type="secondary" className="customer-create-note">
                联系方式允许重复；重复只提示候选，不拦截建档。扩展字段在「设置 › 表单字段 › 客户建档」维护，可随时增删。
              </Typography.Paragraph>
            </BusinessRegistrationSection>
          </BusinessRegistrationForm>
        </FieldConfigContext.Provider>
      </BusinessActionModal>
  );
}
