import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { partyContactFields } from "../shared/contacts/partyContacts";
import { useSession } from "@/shared/state/session";
import { PartyContactFields } from "../shared/contacts/PartyContactFields";
import { IdcardOutlined, UserAddOutlined } from "@ant-design/icons";
import { Input } from "antd";
import type { FormInstance } from "antd";
import { useEffect, useRef } from "react";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { FlatCustomFields } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, type useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { OrderFormField } from "../../shared/api/types/forms";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton, Select } from "../../shared/ui";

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
  const mobile = useH5Viewport();
  const { can } = useSession();
  const canWriteContacts = can("customer.contact.read") && can("customer.contact.write");
  const showContacts = canWriteContacts && !mobile && partyContactFields.some(({ key }) => fieldConfigResource.config[key]?.is_active !== false);
  const sources = useOptionSetResource("CUSTOMER_SOURCE");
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
    <PermissionButton permission="customer.create" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={CUSTOMER_CREATE_FORM_ID} loading={pending} disabled={!fieldConfigResource.ready}>
      建档
    </PermissionButton>
  );
  return (
      <BusinessRegistrationModal
        desktopMinWidth={900}
        h5FormCards
        desktopPresentation={{ icon: <UserAddOutlined aria-hidden />, addCancel: true }}
        cancelButtonProps={{ disabled: pending }}
        title="新建客户"
        open={createOpen}
        closable={!pending}
        maskClosable={!pending}
        onCancel={() => onCancel()}
        wrapClassName="customer-create-modal customer-form-modal registration-design"
        fieldCount={6 + activeDefs.length}
        footer={mobile ? null : createAction}
        destroyOnHidden
        formProps={{
          disabled: pending,
          id: CUSTOMER_CREATE_FORM_ID,
          scope: "CUSTOMER",
          form,
          clearOnDestroy: true,
          colon: false,
          className: "form-no-colon customer-create-form",
          onFinish: onSubmit,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={error} />
            <ErrorBanner error={fieldConfigResource.error} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} />
            <FieldConfigContext.Provider value={fieldConfigResource.config}>
              {registrationForm}
            </FieldConfigContext.Provider>
          </>
        )}
      >
        <BusinessRegistrationSection title={mobile ? "客户信息" : "基础资料"} h5Icon={<IdcardOutlined />} h5Submit={createAction}
          description="联系方式允许重复；重复只提示候选，不拦截建档。扩展字段在「设置 › 表单字段 › 客户建档」维护，可随时增删。">
          <CfgItem name="display_name" label="名字" rules={[{ required: true, whitespace: true, message: "请输入客户名字" }] }>
            <Input />
          </CfgItem>
          <CfgItem name="source" label="客户来源" extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
            <Select
              allowClear
              loading={sources.loading}
              disabled={sources.options === null}
              options={sources.options ?? []}
            />
          </CfgItem>
          {showContacts && <h3 className="registration-subheading">联系方式</h3>}
          {canWriteContacts && <PartyContactFields configured contactLabel="联系人姓名" />}
          {!mobile && activeDefs.length > 0 && <h3 className="registration-subheading">交易信息</h3>}
          <FlatCustomFields fields={activeDefs} />
          <CfgItem className="business-registration-section__field--full" name="note" fixedLabel="客户备注">
            <Input placeholder="可选填" />
          </CfgItem>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
  );
}
