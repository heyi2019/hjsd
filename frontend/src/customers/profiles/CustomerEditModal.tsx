import { RegistrationSummary } from "@/shared/ui/modals/desktop/RegistrationSummary";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { PartyContactFields } from "../shared/contacts/PartyContactFields";
import { partyContactInitialValues } from "../shared/contacts/partyContacts";
import { IdcardOutlined } from "@ant-design/icons";
import { useId } from "react";
import { Form, Input } from "antd";
import type { FormInstance } from "antd";
import type { Customer } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { FlatCustomFields } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, type useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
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
  const canReadContacts = can("customer.contact.read");
  const showWechatUids = can("wechat.read");
  const formId = useId();
  const mobile = useH5Viewport();
  const sources = useOptionSetResource("CUSTOMER_SOURCE");
  const saveAction = (
    <PermissionButton permission="customer.update" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={formId} loading={pending} disabled={!fieldConfigResource.ready}>
      保存
    </PermissionButton>
  );
  return (
      <BusinessRegistrationModal
        desktopMinWidth={900}
        h5FormCards
        desktopPresentation={{ icon: <IdcardOutlined aria-hidden />, addCancel: true }}
        cancelButtonProps={{ disabled: pending }}
        wrapClassName="customer-form-modal registration-design"
        title={editTarget ? `编辑客户 · ${editTarget.customer_no}` : "编辑客户"}
        fieldCount={(showWechatUids ? 8 : 7) + activeDefs.length}
        open={Boolean(editTarget)}
        closable={!pending}
        maskClosable={!pending}
        onCancel={onCancel}
        footer={mobile ? null : saveAction}
        destroyOnHidden
        formProps={{
          id: formId,
          disabled: pending,
          scope: "CUSTOMER",
          form: editForm,
          clearOnDestroy: true,
          colon: false,
          className: "form-no-colon",
          onFinish: onSubmit,
          initialValues: editTarget
              ? {
                  ...editTarget.extra_values,
                  display_name: editTarget.display_name,
                  ...partyContactInitialValues(editTarget),
                  source: editTarget.source ?? undefined,
                  note: editTarget.note ?? "",
                }
              : undefined,
        }}
        renderContent={(registrationForm) => (
          <>
            {!mobile && editTarget && <RegistrationSummary label="客户摘要" items={[
              { label: "客户编号", icon: "number", value: editTarget.customer_no },
              { label: "名字", icon: "person", value: editTarget.display_name },
              ...(canReadContacts ? [{ label: "手机号", icon: "phone" as const, value: editTarget.phone || "—" }] : []),
              { label: "客户备注", icon: "note", value: editTarget.note || "—" },
            ]} />}
            <InlineError error={error} />
            <ErrorBanner error={fieldConfigResource.error} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} />
            <FieldConfigContext.Provider value={fieldConfigResource.config}>{registrationForm}</FieldConfigContext.Provider>
          </>
        )}
      >
        <BusinessRegistrationSection title="客户信息" h5Icon={<IdcardOutlined />} h5Submit={saveAction}>
        <Form.Item name="display_name" label="名字" rules={[{ required: true, whitespace: true, message: "请输入客户名字" }]}>
          <Input />
        </Form.Item>
        <Form.Item name="source" label="客户来源" extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
          <Select
            allowClear
            loading={sources.loading}
            disabled={sources.options === null}
            options={sources.options ?? []}
          />
        </Form.Item>
        {canReadContacts && <PartyContactFields readOnly={!can("customer.contact.write")} contactLabel="联系人姓名" afterWechat={showWechatUids && (
          <Form.Item label={<HelpHint label="微信 UID" text="微信 UID">从关联的微信私信自动获取</HelpHint>}>
            <CustomerWechatUids uids={editTarget?.wechat_uids} />
          </Form.Item>
        )} />}
        <FlatCustomFields fields={activeDefs} showValueTitle />
        <Form.Item className="business-registration-section__field--full" name="note" label="客户备注">
          <Input readOnly={!can("customer.contact.write")} placeholder="可选填" />
        </Form.Item>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
  );
}
