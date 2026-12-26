import { countCustomFields } from "@/shared/lib/formExtra";
import { Form } from "antd";
import { useId, useState } from "react";
import { leadsApi } from "../../shared/api/leads.api";
import type { Lead } from "../../shared/api/types/customers";
import { appMessage } from "../../shared/ui/appFeedback";
import { useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useLeadCustomerSearch } from "./useLeadCustomerSearch";

function operationFields(lead: Lead, values: Record<string, unknown>) {
  const operators = values.operator_user_ids as number[] | undefined;
  return {
    expected_revision: lead.revision,
    operator_user_ids: operators?.length ? operators : undefined,
    extra_values: values.form_extra as Record<string, unknown> | undefined,
  };
}

export function useLeadResolution(write: ReturnType<typeof useAsyncAction>, employeesReady: boolean, load: () => Promise<void>) {
  const closeFormId = useId();
  const convertFormId = useId();
  const convertCustomerSearch = useLeadCustomerSearch();
  const [closeTarget, setCloseTarget] = useState<Lead | null>(null);
  const [convertTarget, setConvertTarget] = useState<Lead | null>(null);
  const closeConfig = useOrderFormConfig(closeTarget ? "LEADCLOSE" : undefined);
  const convertConfig = useOrderFormConfig(convertTarget ? "LEADCONVERT" : undefined);
  const { labels: closeLabels } = useOrderFormSectionLabels(closeTarget ? "LEADCLOSE" : undefined);
  const { labels: convertLabels } = useOrderFormSectionLabels(convertTarget ? "LEADCONVERT" : undefined);
  const countExtra = (fields: typeof closeConfig.config) => countCustomFields(fields, "EXTRA");
  const closeSession = useRequestSession(closeTarget?.id);
  const convertSession = useRequestSession(convertTarget?.id);
  const conflict = write.error?.details;
  const confirmationOrder = conflict?.requires_confirmation === true && conflict.lead_id === convertTarget?.id
    && typeof conflict.order_no === "string" ? conflict.order_no : undefined;
  const [closeForm] = Form.useForm();
  const [convertForm] = Form.useForm();
  const closeLead = async (values: Record<string, unknown>) => {
    if (!closeTarget || !employeesReady) return;
    const token = closeSession.current();
    await write.run(async () => {
      await leadsApi.close(closeTarget.id, { ...operationFields(closeTarget, values), reason: values.reason as string | undefined });
      if (!closeSession.isCurrent(token)) return;
      appMessage.success("需求已关闭"); setCloseTarget(null); closeForm.resetFields(); await load();
    });
  };
  const convertLead = async (values: Record<string, unknown>) => {
    if (!convertTarget || !employeesReady) return;
    const token = convertSession.current();
    await write.run(async () => {
      const orderNo = String(values.order_id ?? "").trim().toUpperCase();
      const customerId = convertTarget.customer_id ?? (values.convert_customer_id as { value: number } | undefined)?.value;
      const saved = await leadsApi.convert(convertTarget.id, {
        ...operationFields(convertTarget, values), order_no: orderNo,
        ...(!convertTarget.customer_id && customerId ? { customer_id: customerId } : {}),
        ...(confirmationOrder === orderNo && values.confirm_cross === true ? {
          confirmed_order_no: orderNo, confirmed_customer_id: customerId,
        } : {}),
      });
      if (!convertSession.isCurrent(token)) return;
      appMessage.success(saved.pending_conversion || !orderNo ? "已保存，待关联" : "需求已转单");
      convertCustomerSearch.close(); setConvertTarget(null); convertForm.resetFields(); await load();
    });
  };

  return {
    closeFormId, convertFormId, convertCustomerSearch, closeLabels, convertLabels, countExtra, confirmationOrder,
    closeTarget, setCloseTarget, convertTarget, setConvertTarget, closeConfig, convertConfig,
    closeForm, convertForm, closeLead, convertLead,
  };
}
