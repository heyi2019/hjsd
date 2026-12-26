import { countCustomFields } from "@/shared/lib/formExtra";
import { Form } from "antd";
import { useId, useState } from "react";
import { leadsApi } from "../../shared/api/leads.api";
import type { Lead } from "../../shared/api/types/customers";
import { appMessage } from "../../shared/ui/appFeedback";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useLeadCustomerSearch } from "./useLeadCustomerSearch";
import { useSession } from "@/shared/state/session";

export function useLeadRegistration(write: ReturnType<typeof useAsyncAction>, { employeesReady, leadTypesReady, load, clearListError, fixedCustomerId }: {
  fixedCustomerId?: number;
  employeesReady: boolean;
  leadTypesReady: boolean;
  load: () => Promise<void>;
  clearListError: () => void;
}) {
  const createFormId = useId();
  const customerSearch = useLeadCustomerSearch();
  const [createOpen, setCreateOpen] = useState(fixedCustomerId != null);
  const [editTarget, setEditTarget] = useState<Lead | null>(null);
  const { can } = useSession();
  const canReassign = (lead: Lead) => lead.status === "CONVERTED" && !lead.customer_disabled && can("lead.convert")
    && Boolean(lead.converted_order_id && lead.converted_order_no);
  const canSelectCustomer = (lead: Lead | null) => can("customer.read") && (!lead?.customer_disabled || lead.can_correct_customer === true) && (lead?.status !== "CONVERTED" || canReassign(lead));
  const canChangeOrder = editTarget !== null && canReassign(editTarget);
  const canPickCustomer = canSelectCustomer(editTarget);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(createOpen ? "LEAD" : undefined);
  const missingRequiredCustomer = fixedCustomerId == null && !editTarget?.customer_id && !canPickCustomer
    && (!config.customer_id || (config.customer_id.is_active && config.customer_id.required));
  const leadTypesUsable = leadTypesReady || Boolean(editTarget?.request_type)
    || Boolean(configReady && config.request_type && (!config.request_type.is_active || !config.request_type.required));
  const activeExtraCount = countCustomFields(config, "EXTRA");
  const draft = useIdempotencyDraft();
  const createSession = useRequestSession(createOpen ? (fixedCustomerId ?? editTarget?.id ?? "new") : null);
  const conflict = write.error?.details;
  const editConfirmationOrder = conflict?.requires_confirmation === true && conflict.lead_id === editTarget?.id
    && typeof conflict.order_no === "string" ? conflict.order_no : undefined;
  const [createForm] = Form.useForm();

  const openCreate = () => {
    clearListError();
    write.clearError();
    setEditTarget(null);
    createForm.resetFields();
    setCreateOpen(true);
    if (canSelectCustomer(null)) customerSearch.open();
  };

  const openEdit = (lead: Lead) => {
    clearListError();
    write.clearError();
    setEditTarget(lead);
    createForm.setFieldsValue({ customer_id: lead.customer_id ?? undefined, request_type: lead.request_type ?? undefined,
      followup_user_id: lead.followup_user_id ?? undefined, next_followup_date: lead.next_followup_date ?? undefined,
      target: lead.target ?? undefined, budget: lead.budget ?? undefined, note: lead.note ?? undefined, form_extra: lead.extra_values });
    setCreateOpen(true);
    if (canSelectCustomer(lead)) customerSearch.open();
  };

  const createLead = async (values: Record<string, unknown>) => {
    if (!configReady || missingRequiredCustomer || customerSearch.loading || !employeesReady || !leadTypesUsable) return;
    await write.run(async () => {
      const token = createSession.current();
      const payload: Record<string, unknown> = { operator_user_ids: values.operator_user_ids as number[] | undefined };
      for (const key of ["request_type", "budget", "target", "note"]) {
        if (key in values) payload[key] = values[key] ?? null;
      }
      const newCustomer = canPickCustomer && values.customer_mode === "new";
      const selection = canPickCustomer && "customer_id" in values ? values.customer_id : editTarget?.customer_id;
      const customerId = selection == null ? null : Number(selection);
      if (newCustomer) {
        const customer = values.customer_input as { display_name?: string; source?: string } | undefined;
        if (customer) payload.customer_input = { display_name: customer.display_name?.trim(), source: customer.source };
      } else if (customerId !== (editTarget?.customer_id ?? null)) {
        payload.customer_id = customerId;
      }
      // 表单未渲染的字段不参与更新，主动清空才发送 null。
      const followupUser = values.followup_user_id ?? null;
      if ("followup_user_id" in values && followupUser !== (editTarget?.followup_user_id ?? null)) {
        payload.followup_user_id = followupUser;
      }
      const followupDate = values.next_followup_date || null;
      if ("next_followup_date" in values && followupDate !== (editTarget?.next_followup_date ?? null)) {
        payload.next_followup_date = followupDate;
      }
      if (editTarget?.customer_disabled && (newCustomer || customerId !== editTarget.customer_id)) {
        const reason = String(values.correction_reason ?? "").trim();
        if (!reason || (!newCustomer && !customerId)) throw new Error("请选择正常客户并填写更正原因");
        payload.correction_reason = reason;
      }
      if (fixedCustomerId != null) payload.customer_id = fixedCustomerId;
      if ("form_extra" in values) payload.extra_values = values.form_extra;
      const selectedOrder = String(values.order_id ?? "").trim().toUpperCase();
      // 换客户也要重新核对原订单；只编辑普通资料时不重复提交客户或订单。
      if (canChangeOrder && (selectedOrder || newCustomer || customerId !== editTarget.customer_id)) {
        if (!newCustomer && !customerId) throw new Error("已转化需求必须保留关联客户");
        const orderNo = selectedOrder || editTarget.converted_order_no;
        payload.conversion = { order_no: orderNo, expected_order_id: editTarget.converted_order_id,
          ...(editConfirmationOrder === orderNo && values.confirm_cross === true ? {
            confirmed_order_no: orderNo,
            // 新建客户首次冲突会回滚，重试需确认同一份草稿，不能沿用临时客户 ID。
            ...(newCustomer ? { confirmed_customer_input: payload.customer_input } : { confirmed_customer_id: customerId }),
          } : {}) };
      }
      if (editTarget) await leadsApi.update(editTarget.id, { ...payload, expected_revision: editTarget.revision });
      else await leadsApi.create(payload, draft.get(token).key);
      if (!createSession.isCurrent(token)) return;
      appMessage.success(editTarget ? "客户需求已更新" : "客户需求已创建"); customerSearch.close(); setCreateOpen(false); setEditTarget(null); createForm.resetFields(); await load();
    });
  };
  return {
    createFormId, customerSearch, createOpen, setCreateOpen, editTarget, openEdit,
    config, configReady, configError, retryConfig, activeExtraCount, leadTypesUsable, canPickCustomer, canChangeOrder, missingRequiredCustomer,
    resetDraft: draft.reset, editConfirmationOrder, createForm, openCreate, createLead,
  };
}
