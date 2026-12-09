import { Form } from "antd";
import { useCustomerColumns } from "./useCustomerColumns";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { useEffect, useRef, useState } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { customersApi } from "../../shared/api/customers.api";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { Customer } from "../../shared/api/types/customers";
import { useOptionSet } from "../../shared/lib/optionSets";
import { appMessage } from "../../shared/ui/appFeedback";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { collectExtras } from "../shared/customer-form-extra";
import type { CustomerDetailSelection } from "./CustomerDetailDrawer";

export function useCustomerController({ active = true, focusId, load, mobileDetail = false, onStatusChanged }: {
  active?: boolean;
  focusId?: number;
  load: () => Promise<void>;
  mobileDetail?: boolean;
  onStatusChanged?: () => void;
}) {
  const mobile = useMobileViewport();
  const fieldConfigResource = useOrderFormConfig("CUSTOMER");
  const { config: fieldConfig } = fieldConfigResource;
  const fieldDefs = Object.values(fieldConfig).filter((field) => field.is_custom);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Customer | null>(null);
  const [detailSelection, setDetailSelection] = useState<CustomerDetailSelection | null>(null);
  const [mergeTarget, setMergeTarget] = useState<Customer | null>(null);
  const write = useAsyncAction();
  const { employees, settled: employeesSettled } = useEmployeeOptions();
  const creatorOptions = employeesSettled ? employees.map((item) => ({ label: item.display_name || item.username, value: item.username })) : null;
  const customerStatusOptions = useOptionSet("CUSTOMER_STATUS");
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();

  const activeDefs = fieldDefs.filter((def) => def.is_active);
  const openDetail = (row: Customer) => setDetailSelection({ id: row.id, row });
  const handledFocusRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active || focusId == null || handledFocusRef.current === focusId) return;
    handledFocusRef.current = focusId;
    setDetailSelection({ id: focusId });
  }, [active, focusId]);

  const submitCreate = async (values: Record<string, unknown>) => {
    if (!fieldConfigResource.ready) return;
    await write.run(async () => {
      const extraValues = collectExtras(values, activeDefs);
      const result = await customersApi.create({
        display_name: values.display_name as string,
        contact_name: values.contact_name as string,
        phone: values.phone as string,
        wechat: values.wechat as string,
        qq: values.qq as string,
        source: (values.source as string) || null,
        source_other: (values.source_other as string) || null,
        note: (values.note as string) || null,
        extra_values: Object.keys(extraValues).length > 0 ? extraValues : undefined,
      });
      if (result.duplicate_candidates.length > 0) {
        appMessage.warning(`已建档，检测到 ${result.duplicate_candidates.length} 条重复候选（未拦截）`);
      } else {
        appMessage.success("客户已建档");
      }
      setCreateOpen(false);
      form.resetFields();
      await load();
    });
  };

  const submitEdit = async (values: Record<string, unknown>) => {
    if (!editTarget || !fieldConfigResource.ready) return;
    await write.run(async () => {
      const extraValues = collectExtras(values, activeDefs, { includeEmpty: true });
      await customersApi.patch(editTarget.id, {
        display_name: values.display_name as string,
        contact_name: values.contact_name as string,
        phone: values.phone as string,
        wechat: values.wechat as string,
        qq: values.qq as string,
        source: (values.source as string) || null,
        source_other: (values.source_other as string) || null,
        note: (values.note as string) || null,
        extra_values: extraValues,
      });
      appMessage.success("客户已更新");
      setEditTarget(null);
      editForm.resetFields();
      await load();
    });
  };

  const clearActionError = write.clearError;
  const cancelEdit = () => { clearActionError(); setEditTarget(null); editForm.resetFields(); };
  const closeDetail = () => setDetailSelection(null);
  const requestEdit = (target: Customer) => { closeDetail(); clearActionError(); setEditTarget(target); };
  const requestMerge = (target: Customer) => { clearActionError(); setMergeTarget(target); };
  const cancelMerge = () => setMergeTarget(null);
  const changeStatus = async (row: Customer) => {
    await customersApi.setStatus(row.id, row.status === "ACTIVE" ? "DISABLED" : "ACTIVE");
    appMessage.success(row.status === "ACTIVE" ? "客户已拉黑，历史关系保留" : "客户已解除拉黑");
    await load();
    onStatusChanged?.();
  };
  const { columns, arrangeColumns } = useCustomerColumns({ mobile, mobileDetail, fieldConfigResource, fieldDefs, openDetail, requestMerge, changeStatus });

  return {
    activeDefs, actionError: write.error, actionPending: write.pending,
    arrangeColumns, cancelEdit, cancelMerge, closeDetail, clearActionError, columns,
    createOpen, customerStatusOptions, creatorOptions, detailSelection,
    editForm, editTarget, fieldConfigResource, fieldDefs, form, mergeTarget, requestEdit,
    setCreateOpen, submitCreate, submitEdit, write,
  };
}
