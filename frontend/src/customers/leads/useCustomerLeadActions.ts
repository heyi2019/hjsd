import { countCustomFields } from "@/shared/lib/formExtra";
import { Form } from "antd";
import { useId, useState } from "react";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead } from "../../shared/api/types/customers";
import { appMessage } from "../../shared/ui/appFeedback";
import { useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useLeadCustomerSearch } from "./useLeadCustomerSearch";

export function useCustomerLeadActions({ employeesReady, leadTypesReady, load, clearListError, fixedCustomerId }: {
  fixedCustomerId?: number;
  employeesReady: boolean;
  leadTypesReady: boolean;
  load: () => Promise<void>;
  clearListError: () => void;
}) {
  const createFormId = useId();
  const closeFormId = useId();
  const convertFormId = useId();
  const customerSearch = useLeadCustomerSearch();
  const convertCustomerSearch = useLeadCustomerSearch();
  const [createOpen, setCreateOpen] = useState(fixedCustomerId != null);
  const [editTarget, setEditTarget] = useState<Lead | null>(null);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(createOpen ? "LEAD" : undefined);
  const leadTypesUsable = leadTypesReady || Boolean(configReady && config.request_type && (!config.request_type.is_active || !config.request_type.required));
  const activeExtraCount = countCustomFields(config, "EXTRA");
  const [closeTarget, setCloseTarget] = useState<Lead | null>(null);
  const [convertTarget, setConvertTarget] = useState<Lead | null>(null);
  const closeConfig = useOrderFormConfig(closeTarget ? "LEADCLOSE" : undefined);
  const convertConfig = useOrderFormConfig(convertTarget ? "LEADCONVERT" : undefined);
  const { labels: closeLabels } = useOrderFormSectionLabels(closeTarget ? "LEADCLOSE" : undefined);
  const { labels: convertLabels } = useOrderFormSectionLabels(convertTarget ? "LEADCONVERT" : undefined);
  const countExtra = (fields: typeof config) => countCustomFields(fields, "EXTRA");
  const write = useAsyncAction();
  const createSession = useRequestSession(createOpen ? (fixedCustomerId ?? editTarget?.id ?? "new") : null);
  const convertSession = useRequestSession(convertTarget?.id);
  const conflict = write.error?.details;
  const confirmationOrder = conflict?.requires_confirmation === true && conflict.lead_id === convertTarget?.id
    && typeof conflict.order_no === "string" ? conflict.order_no : undefined;
  const editConfirmationOrder = conflict?.requires_confirmation === true && conflict.lead_id === editTarget?.id
    && typeof conflict.order_no === "string" ? conflict.order_no : undefined;
  const [createForm] = Form.useForm();
  const [closeForm] = Form.useForm();
  const [convertForm] = Form.useForm();

  const openCreate = () => {
    clearListError();
    write.clearError();
    setEditTarget(null);
    createForm.resetFields();
    setCreateOpen(true);
    customerSearch.open();
  };

  const openEdit = (lead: Lead) => {
    clearListError();
    write.clearError();
    setEditTarget(lead);
    createForm.setFieldsValue({ customer_id: lead.customer_id ?? undefined, request_type: lead.request_type ?? undefined,
      followup_user_id: lead.followup_user_id ?? undefined, next_followup_date: lead.next_followup_date ?? undefined,
      target: lead.target ?? undefined, budget: lead.budget ?? undefined, note: lead.note ?? undefined, form_extra: lead.extra_values });
    setCreateOpen(true);
    customerSearch.open();
  };

  const createLead = async (values: Record<string, unknown>) => {
    if (!configReady || customerSearch.loading || !employeesReady || !leadTypesUsable) return;
    await write.run(async () => {
      const token = createSession.current();
      const payload: Record<string, unknown> = { operator_user_ids: values.operator_user_ids as number[] | undefined };
      for (const key of ["customer_id", "request_type", "budget", "target", "note"]) {
        if (key in values) payload[key] = key === "customer_id" && values[key] != null ? Number(values[key]) : values[key] ?? null;
      }
      if (values.customer_mode === "new") {
        const customer = values.customer_input as { display_name?: string; source?: string } | undefined;
        if (customer) payload.customer_input = { display_name: customer.display_name?.trim(), source: customer.source };
        delete payload.customer_id;
      }
      if (values.followup_user_id != null || editTarget?.followup_user_id != null) {
        payload.followup_user_id = values.followup_user_id ?? null;
      }
      if (values.next_followup_date || editTarget?.next_followup_date) {
        payload.next_followup_date = values.next_followup_date || null;
      }
      if (fixedCustomerId != null) payload.customer_id = fixedCustomerId;
      if ("form_extra" in values) payload.extra_values = values.form_extra;
      const orderNo = String(values.order_id ?? "").trim().toUpperCase();
      if (editTarget?.status === "CONVERTED" && orderNo) {
        if (editTarget.converted_order_id == null) throw new Error("原关联订单不可用，请重新加载");
        payload.conversion = { order_no: orderNo, expected_order_id: editTarget.converted_order_id,
          ...(editConfirmationOrder === orderNo && values.confirm_cross === true ? { confirmed_order_no: orderNo } : {}) };
      }
      if (editTarget) await leadsApi.update(editTarget.id, { ...payload, expected_revision: editTarget.revision });
      else await leadsApi.create(payload);
      if (!createSession.isCurrent(token)) return;
      appMessage.success(editTarget ? "客户需求已更新" : "客户需求已创建"); customerSearch.close(); setCreateOpen(false); setEditTarget(null); createForm.resetFields(); await load();
    });
  };
  const closeLead = async (values: Record<string, unknown>) => {
    if (!closeTarget || !employeesReady) return;
    await write.run(async () => {
      const operatorUserIds = values.operator_user_ids as number[] | undefined;
      if (operatorUserIds?.length) await leadsApi.close(closeTarget.id, values.reason as string, values.form_extra as Record<string, unknown> | undefined, operatorUserIds);
      else await leadsApi.close(closeTarget.id, values.reason as string, values.form_extra as Record<string, unknown> | undefined);
      appMessage.success("需求已关闭"); setCloseTarget(null); closeForm.resetFields(); await load();
    });
  };
  const convertLead = async (values: Record<string, unknown>) => {
    if (!convertTarget || !employeesReady) return;
    const token = convertSession.current();
    await write.run(async () => {
      const operatorIds = values.operator_user_ids as number[] | undefined;
      const extras = values.form_extra as Record<string, unknown> | undefined;
      const orderNo = String(values.order_id ?? "").trim().toUpperCase();
      const customerId = values.convert_customer_id != null ? Number(values.convert_customer_id) : undefined;
      // 缺客户补录时才追加 customer_id，其余情况保持原有调用签名不变。
      let saved: Lead;
      if (confirmationOrder === orderNo && values.confirm_cross === true) {
        saved = customerId != null
          ? await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds, orderNo, customerId)
          : await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds, orderNo);
      } else if (operatorIds?.length) {
        saved = customerId != null
          ? await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds, undefined, customerId)
          : await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds);
      } else {
        saved = customerId != null
          ? await leadsApi.convert(convertTarget.id, orderNo, extras, undefined, undefined, customerId)
          : await leadsApi.convert(convertTarget.id, orderNo, extras);
      }
      if (!convertSession.isCurrent(token)) return;
      appMessage.success(saved.pending_conversion || !orderNo ? "已保存，待关联" : "需求已转单"); setConvertTarget(null); convertForm.resetFields(); await load();
    });
  };

  return {
    createFormId, closeFormId, convertFormId, customerSearch, convertCustomerSearch, createOpen, setCreateOpen, editTarget, openEdit,
    config, configReady, configError, retryConfig, activeExtraCount, leadTypesUsable,
    closeTarget, setCloseTarget, convertTarget, setConvertTarget, closeConfig, convertConfig,
    closeLabels, convertLabels, countExtra, write, confirmationOrder, editConfirmationOrder,
    createForm, closeForm, convertForm, openCreate, createLead, closeLead, convertLead,
  };
}
