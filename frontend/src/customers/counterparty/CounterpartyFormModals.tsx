import { usePartyCreateKey } from "@/shared/forms/party-input/usePartyCreateKey";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { PartyContactFields } from "../shared/PartyContactFields";
import { partyContactsFromForm, partyContactInitialValues } from "../shared/partyContacts";
import { ContactsOutlined, EditOutlined, TeamOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { useEffect, useId, useRef } from "react";
import { counterpartiesApi } from "../../shared/api/counterparties.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useOptionSet, useOptionSetResource, useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { collectExtras } from "../shared/customer-form-extra";

export function CounterpartyFormModals({
  open, editTarget, fieldConfigResource, counterpartyTypeOptions, listError,
  onCloseCreate, onCloseEdit, onSaved,
}: {
  open: boolean;
  editTarget: Counterparty | null;
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  counterpartyTypeOptions: ReturnType<typeof useOptionSet>;
  listError: boolean;
  onCloseCreate: () => void;
  onCloseEdit: () => void;
  onSaved: () => Promise<void>;
}) {
  const mobile = useH5Viewport();
  const sources = useOptionSetResource("SUPPLIER_SOURCE", Boolean(open || editTarget));
  const sourceHistory = useOptionSetWithHistory("SUPPLIER_SOURCE");
  const editSourceOptions = sourceHistory && editTarget?.source && !sourceHistory.some((item) => item.value === editTarget.source)
    ? [...sourceHistory, { value: editTarget.source, label: editTarget.source, disabled: true }]
    : sourceHistory;
  const typeHistory = useOptionSetWithHistory("COUNTERPARTY_TYPE");
  const editTypeOptions = typeHistory && editTarget && !typeHistory.some((item) => item.value === editTarget.type)
    ? [...typeHistory, { value: editTarget.type, label: editTarget.type, disabled: true }]
    : typeHistory;
  const createFormId = useId();
  const editFormId = useId();
  const { config: fieldConfig, ready: fieldConfigReady, error: fieldConfigError, retry: retryFieldConfig } = fieldConfigResource;
  const { labels } = useOrderFormSectionLabels(open || editTarget ? "COUNTERPARTY" : undefined);
  const fieldDefs = Object.values(fieldConfig).filter((field) => field.is_custom);
  const activeExtraCount = fieldDefs.filter((field) => field.is_active && (field.section ?? "EXTRA") === "EXTRA").length;
  const write = useAsyncAction();
  const session = useRequestSession(open ? "create" : editTarget?.id);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const createInitialized = useRef(false);
  useEffect(() => {
    if (!open) { createInitialized.current = false; return; }
    if (createInitialized.current || !counterpartyTypeOptions) return;
    createInitialized.current = true;
    const selected = counterpartyTypeOptions.find((item) => item.is_default && !item.disabled)
      ?? counterpartyTypeOptions.find((item) => item.value === "PEER" && !item.disabled);
    form.setFieldValue("type", selected?.value);
  }, [open, counterpartyTypeOptions, form]);
  useEffect(() => {
    if (open || editTarget) write.clearError();
  }, [open, editTarget, write.clearError]);

  const collectCounterpartyExtras = (values: Record<string, unknown>, includeEmpty = false) => {
    const formExtra = values.form_extra;
    const nestedValues = formExtra && typeof formExtra === "object" && !Array.isArray(formExtra)
      ? formExtra as Record<string, unknown>
      : {};
    return collectExtras(nestedValues, fieldDefs, { includeEmpty });
  };

  const createKey = usePartyCreateKey();
  const submit = async (values: Record<string, unknown>) => {
    if (!fieldConfigReady) return;
    const token = session.current();
    await write.run(async () => {
      const payload = {
        display_name: values.display_name as string,
        type: values.type as string,
        ...partyContactsFromForm(values),
        source: (values.source as string) || null,
        note: (values.note as string) || null,
        extra_values: collectCounterpartyExtras(values),
      };
      await counterpartiesApi.create(payload, createKey(token, payload));
      if (!session.isCurrent(token)) return;
      appMessage.success("合作方已建档");
      onCloseCreate();
      form.resetFields();
      await onSaved();
    });
  };

  const submitEdit = async (values: Record<string, unknown>) => {
    if (!editTarget || !fieldConfigReady) return;
    const token = session.current();
    await write.run(async () => {
      await counterpartiesApi.patch(editTarget.id, {
        expected_revision: editTarget.revision,
        display_name: values.display_name as string,
        type: values.type as string,
        ...partyContactsFromForm(values),
        source: (values.source as string) || null,
        note: (values.note as string) || null,
        extra_values: collectCounterpartyExtras(values, true),
      });
      if (!session.isCurrent(token)) return;
      appMessage.success("合作方已更新");
      onCloseEdit();
      editForm.resetFields();
      await onSaved();
    });
  };

  const createAction = (
    <PermissionButton permission="counterparty.create" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={createFormId} loading={write.pending} disabled={listError || !counterpartyTypeOptions || !fieldConfigReady}>
      建档
    </PermissionButton>
  );

  const saveAction = (
    <PermissionButton permission="counterparty.update" type="primary" className={mobile ? "h5-form-submit" : undefined} htmlType="submit" form={editFormId} loading={write.pending} disabled={!fieldConfigReady}>
      保存
    </PermissionButton>
  );
  return (
    <>
      <BusinessRegistrationModal
        desktopMinWidth={900}
        h5FormCards h5Sheet="adaptive"
        wrapClassName="customer-form-modal registration-design"
        desktopPresentation={{ icon: <TeamOutlined aria-hidden />, addCancel: true }}
        cancelButtonProps={{ disabled: write.pending }}
        title="新建合作方" fieldCount={6 + activeExtraCount} open={open} closable={!write.pending} maskClosable={!write.pending} onCancel={() => { if (write.isPending()) return; write.clearError(); onCloseCreate(); }} footer={mobile ? null : createAction}
        destroyOnHidden
        formProps={{
          id: createFormId,
          disabled: write.pending,
          scope: "COUNTERPARTY",
          form,
          clearOnDestroy: true,
          colon: false,
          className: "form-no-colon",
          onFinish: submit,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={write.error} />
            <ErrorBanner error={fieldConfigError} onRetry={retryFieldConfig} />
            <FieldConfigContext.Provider value={fieldConfig}><SectionLabelsContext.Provider value={labels}>
            {registrationForm}
            </SectionLabelsContext.Provider></FieldConfigContext.Provider>
          </>
        )}
      >
        <BusinessRegistrationSection title="合作方信息" h5Icon={<ContactsOutlined />} h5Submit={!activeExtraCount && createAction}>
        <CfgItem name="display_name" label="名称" rules={[{ required: true }]}>
          <Input />
        </CfgItem>
        <CfgItem name="type" label="类型" rules={[{ required: true }]}>
          <Select options={counterpartyTypeOptions ?? []} />
        </CfgItem>
        <CfgItem name="source" fixedLabel="合作方来源" extra={!fieldConfigError && sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
          <Select allowClear loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []} />
        </CfgItem>
        <PartyContactFields configured showQQ={false} />
        </BusinessRegistrationSection>
        <CustomFieldSection testIdSuffix="counterparty-create" afterFields={mobile && createAction} />
      </BusinessRegistrationModal>

      <BusinessRegistrationModal
        desktopMinWidth={900}
        h5FormCards h5Sheet="adaptive"
        wrapClassName="customer-form-modal registration-design"
        title={editTarget ? `编辑合作方 · ${editTarget.counterparty_no}` : "编辑合作方"}
        fieldCount={8 + activeExtraCount}
        desktopPresentation={{ icon: <EditOutlined aria-hidden />, addCancel: true }}
        cancelButtonProps={{ disabled: write.pending }}
        open={Boolean(editTarget)}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={() => {
          if (write.isPending()) return;
          write.clearError();
          onCloseEdit();
          editForm.resetFields();
        }}
        footer={mobile ? null : saveAction}
        destroyOnHidden
        formProps={{
          id: editFormId,
          disabled: write.pending,
          scope: "COUNTERPARTY",
          form: editForm,
          clearOnDestroy: true,
          colon: false,
          className: "form-no-colon",
          onFinish: submitEdit,
          initialValues: editTarget
              ? {
                  display_name: editTarget.display_name,
                  type: editTarget.type,
                  ...partyContactInitialValues(editTarget),
                  source: editTarget.source ?? undefined,
                  note: editTarget.note ?? "",
                  form_extra: editTarget.extra_values ?? {},
                }
              : undefined,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={write.error} />
            <ErrorBanner error={fieldConfigError} onRetry={retryFieldConfig} />
            <FieldConfigContext.Provider value={fieldConfig}><SectionLabelsContext.Provider value={labels}>
            {registrationForm}
            </SectionLabelsContext.Provider></FieldConfigContext.Provider>
          </>
        )}
      >
        <BusinessRegistrationSection title="合作方信息" h5Icon={<ContactsOutlined />} h5Submit={!activeExtraCount && saveAction}>
        <Form.Item name="display_name" label="名称" rules={[{ required: true }]}>
          <Input />
        </Form.Item>
        <Form.Item name="type" label="类型" rules={[{ required: true }]}>
          <Select loading={!typeHistory} disabled={!typeHistory} options={editTypeOptions ?? []} />
        </Form.Item>
        <Form.Item name="source" label="合作方来源" extra={!fieldConfigError && sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
          <Select allowClear loading={sources.loading} disabled={sources.options === null} options={editSourceOptions ?? []} />
        </Form.Item>
        <PartyContactFields />
        <Form.Item name="note" label="备注" className="counterparty-form-note">
          <Input placeholder="可选填" />
        </Form.Item>
        </BusinessRegistrationSection>
        <CustomFieldSection testIdSuffix="counterparty-edit" afterFields={mobile && saveAction} />
      </BusinessRegistrationModal>
    </>
  );
}
