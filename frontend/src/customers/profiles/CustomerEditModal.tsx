import { IdcardOutlined } from "@ant-design/icons";
import { useId } from "react";
import { Form, Input } from "antd";
import type { FormInstance } from "antd";
import type { Customer } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import { useSession } from "../../shared/state/session";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton, Select } from "../../shared/ui";
import { CustomerWechatUids } from "./CustomerWechatUids";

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
  const { can } = useSession();
  const showWechatUids = can("wechat.read");
  const formId = useId();
  const sources = useOptionSetResource("CUSTOMER_SOURCE");
  const saveAction = (
    <PermissionButton permission="customer.update" type="primary" htmlType="submit" form={formId} loading={pending} disabled={!fieldConfigResource.ready}>
      保存
    </PermissionButton>
  );
  return (
      <BusinessRegistrationModal
        h5Card
        desktopPresentation={{ icon: <IdcardOutlined aria-hidden />, addCancel: true }}
        cancelButtonProps={{ disabled: pending }}
        wrapClassName="customer-form-modal"
        title={editTarget ? `编辑客户 · ${editTarget.customer_no}` : "编辑客户"}
        fieldCount={(showWechatUids ? 8 : 7) + activeDefs.length}
        open={Boolean(editTarget)}
        closable={!pending}
        maskClosable={!pending}
        onCancel={onCancel}
        footer={saveAction}
        h5FooterAction={saveAction}
        destroyOnHidden
        formProps={{
          id: formId,
          disabled: pending,
          scope: "CUSTOMER",
          form: editForm,
          colon: false,
          className: "form-no-colon",
          onFinish: onSubmit,
          initialValues: editTarget
              ? {
                  ...editTarget.extra_values,
                  display_name: editTarget.display_name,
                  contact_name: editTarget.contact_name ?? "",
                  phone: editTarget.phone ?? "",
                  wechat: editTarget.wechat ?? "",
                  qq: editTarget.qq ?? "",
                  source: editTarget.source ?? undefined,
                  note: editTarget.note ?? "",
                }
              : undefined,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={error} />
            <ErrorBanner error={fieldConfigResource.error} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} />
            {registrationForm}
          </>
        )}
      >
        <BusinessRegistrationSection className="customer-create-section" title="客户信息">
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
          />
        </Form.Item>
        <Form.Item name="contact_name" label="联系人姓名">
          <Input />
        </Form.Item>
        <Form.Item name="phone" label="手机号">
          <Input />
        </Form.Item>
        <Form.Item name="wechat" label="微信号">
          <Input />
        </Form.Item>
        {showWechatUids && (
          <Form.Item label="微信 UID" tooltip="从关联的微信私信自动获取">
            <CustomerWechatUids uids={editTarget?.wechat_uids} />
          </Form.Item>
        )}
        <Form.Item name="qq" label="QQ">
          <Input />
        </Form.Item>
        {activeDefs.map((def) => (
          <CustomFormField key={def.field_key} def={def} flat showValueTitle />
        ))}
        <Form.Item className="business-registration-section__field--full" name="note" label="客户备注">
          <Input placeholder="可选填" />
        </Form.Item>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
  );
}
