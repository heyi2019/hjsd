import { usePartyCreateKey } from "@/shared/forms/party-input/usePartyCreateKey";
import { partyContactsFromForm } from "../shared/contacts/partyContacts";
import { Form } from "antd";
import { useEffect, useRef } from "react";
import { counterpartiesApi } from "../../shared/api/counterparties.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { appMessage } from "../../shared/ui/appFeedback";
import { collectExtras } from "../shared/fields/customer-form-extra";

export function useCounterpartyForm({ open, editTarget, counterpartyTypeOptions, fieldConfigResource, onCloseCreate, onCloseEdit, onSaved }: {
  open: boolean;
  editTarget: Counterparty | null;
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  counterpartyTypeOptions: ReturnType<typeof useOptionSet>;
  onCloseCreate: () => void;
  onCloseEdit: () => void;
  onSaved: () => Promise<void>;
}) {
  const { config: fieldConfig, ready: fieldConfigReady } = fieldConfigResource;
  const fieldDefs = Object.values(fieldConfig).filter((field) => field.is_custom);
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

  function payloadFor(values: Record<string, unknown>, editing: boolean) {
    return {
      display_name: values.display_name as string,
      type: values.type as string,
      ...partyContactsFromForm(values),
      source: (values.source as string) || null,
      note: (values.note as string) || null,
      extra_values: collectCounterpartyExtras(values, editing),
    };
  }

  const createKey = usePartyCreateKey();
  const submit = async (values: Record<string, unknown>) => {
    if (!fieldConfigReady) return;
    const token = session.current();
    await write.run(async () => {
      const payload = payloadFor(values, false);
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
        ...payloadFor(values, true),
      });
      if (!session.isCurrent(token)) return;
      appMessage.success("合作方已更新");
      onCloseEdit();
      editForm.resetFields();
      await onSaved();
    });
  };

  return { write, form, editForm, submit, submitEdit };
}
