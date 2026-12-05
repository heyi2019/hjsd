import { Form } from "antd";
import { useId, useState } from "react";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead } from "../../shared/api/types/customers";
import { appMessage } from "../../shared/ui/appFeedback";
import { useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useLeadCustomerSearch } from "./useLeadCustomerSearch";

export function useCustomerLeadActions({ employeesReady, leadTypesReady, load, clearListError }: {
  employeesReady: boolean;
  leadTypesReady: boolean;
  load: () => Promise<void>;
  clearListError: () => void;
}) {
  const createFormId = useId();
  const closeFormId = useId();
  const convertFormId = useId();
  const customerSearch = useLeadCustomerSearch();
  const [createOpen, setCreateOpen] = useState(false);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(createOpen ? "LEAD" : undefined);
  const activeExtraCount = Object.values(config).filter((field) => field.is_custom && field.is_active && (field.section ?? "EXTRA") === "EXTRA").length;
  const [closeTarget, setCloseTarget] = useState<Lead | null>(null);
  const [convertTarget, setConvertTarget] = useState<Lead | null>(null);
  const closeConfig = useOrderFormConfig(closeTarget ? "LEADCLOSE" : undefined);
  const convertConfig = useOrderFormConfig(convertTarget ? "LEADCONVERT" : undefined);
  const { labels: closeLabels } = useOrderFormSectionLabels(closeTarget ? "LEADCLOSE" : undefined);
  const { labels: convertLabels } = useOrderFormSectionLabels(convertTarget ? "LEADCONVERT" : undefined);
  const countExtra = (fields: typeof config) => Object.values(fields).filter((field) => field.is_custom && field.is_active && (field.section ?? "EXTRA") === "EXTRA").length;
  const write = useAsyncAction();
  const convertSession = useRequestSession(convertTarget?.id);
  const conflict = write.error?.details;
  const confirmationOrder = conflict?.requires_confirmation === true && conflict.lead_id === convertTarget?.id
    && typeof conflict.order_no === "string" ? conflict.order_no : undefined;
  const [createForm] = Form.useForm();
  const [closeForm] = Form.useForm();
  const [convertForm] = Form.useForm();

  const openCreate = () => {
    clearListError();
    write.clearError();
    setCreateOpen(true);
    customerSearch.open();
  };

  const createLead = async (values: Record<string, unknown>) => {
    if (!configReady || customerSearch.loading || !employeesReady || !leadTypesReady) return;
    await write.run(async () => {
      await leadsApi.create({ customer_id: Number(values.customer_id), request_type: values.request_type as string, budget: values.budget as string, target: values.target as string, note: values.note as string, extra_values: values.form_extra, operator_user_ids: values.operator_user_ids as number[] | undefined });
      appMessage.success("客户需求已创建"); customerSearch.close(); setCreateOpen(false); createForm.resetFields(); await load();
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
      if (confirmationOrder === orderNo && values.confirm_cross === true) {
        await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds, orderNo);
      } else if (operatorIds?.length) {
        await leadsApi.convert(convertTarget.id, orderNo, extras, operatorIds);
      } else {
        await leadsApi.convert(convertTarget.id, orderNo, extras);
      }
      if (!convertSession.isCurrent(token)) return;
      appMessage.success("需求已转单"); setConvertTarget(null); convertForm.resetFields(); await load();
    });
  };

  return {
    createFormId, closeFormId, convertFormId, customerSearch, createOpen, setCreateOpen,
    config, configReady, configError, retryConfig, activeExtraCount,
    closeTarget, setCloseTarget, convertTarget, setConvertTarget, closeConfig, convertConfig,
    closeLabels, convertLabels, countExtra, write, confirmationOrder,
    createForm, closeForm, convertForm, openCreate, createLead, closeLead, convertLead,
  };
}
