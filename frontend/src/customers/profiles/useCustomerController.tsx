import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { usePartyCreateKey } from "@/shared/forms/party-input/usePartyCreateKey";
import { partyContactsFromForm } from "../shared/contacts/partyContacts";
import { Form } from "antd";
import { useSession } from "../../shared/state/session";
import { useCustomerColumns } from "./useCustomerColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useMemo, useState } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { customersApi } from "../../shared/api/customers.api";
import { useCreatorOptions } from "../shared/list/useCreatorOptions";
import type { Customer } from "../../shared/api/types/customers";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { appMessage } from "../../shared/ui/appFeedback";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { collectExtras } from "../shared/fields/customer-form-extra";
import { usePartyDetailSelection } from "../shared/detail/usePartyDetailSelection";

// 加载期静态兜底：与后端 CustomerStatus 枚举及 PARTY_LABELS 一致。
const CUSTOMER_STATUS_FALLBACK = [
  { value: "ACTIVE", label: "正常" },
  { value: "DISABLED", label: "已拉黑" },
  { value: "MERGED", label: "已合并" },
];

export function useCustomerController({ active = true, focusId, load, onStatusChanged }: {
  active?: boolean;
  focusId?: number;
  load: () => Promise<void>;
  onStatusChanged?: () => void;
}) {
  const mobile = useH5Viewport();
  const fieldConfigResource = useOrderFormConfig("CUSTOMER");
  const { config: fieldConfig } = fieldConfigResource;
  const fieldDefs = useMemo(() => Object.values(fieldConfig).filter(field => field.is_custom), [fieldConfig]);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Customer | null>(null);
  const { detailSelection, openDetail, closeDetail } = usePartyDetailSelection<Customer>(active, focusId);
  const [mergeTarget, setMergeTarget] = useState<Customer | null>(null);
  const write = useAsyncAction();
  const { creatorOptions, creatorLabels } = useCreatorOptions();
  const customerStatusOptions = useOptionSet("CUSTOMER_STATUS") ?? CUSTOMER_STATUS_FALLBACK;
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const { can } = useSession();
  const canWriteContacts = can("customer.contact.read") && can("customer.contact.write");

  const activeDefs = fieldDefs.filter((def) => def.is_active);
  const createKey = usePartyCreateKey();
  const session = useRequestSession(createOpen ? "new" : editTarget?.id);
  const submitCreate = async (values: Record<string, unknown>) => {
    if (!fieldConfigResource.ready) return;
    await write.run(async () => {
      const extraValues = collectExtras(values, activeDefs);
      const token = session.current();
      const payload = {
        display_name: values.display_name as string,
        ...(canWriteContacts ? partyContactsFromForm(values) : {}),
        source: (values.source as string) || null,
        note: (values.note as string) || null,
        extra_values: Object.keys(extraValues).length > 0 ? extraValues : undefined,
      };
      const result = await customersApi.create(payload, createKey(token, payload));
      if (!session.isCurrent(token)) return;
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
      const token = session.current();
      await customersApi.patch(editTarget.id, {
        expected_revision: editTarget.revision,
        display_name: values.display_name as string,
        ...(canWriteContacts ? partyContactsFromForm(values) : {}),
        ...(can("customer.contact.write") ? { note: (values.note as string) || null } : {}),
        source: (values.source as string) || null,
        extra_values: extraValues,
      });
      if (!session.isCurrent(token)) return;
      appMessage.success("客户已更新");
      setEditTarget(null);
      editForm.resetFields();
      await load();
    });
  };

  const clearActionError = write.clearError;
  const cancelEdit = () => { clearActionError(); setEditTarget(null); editForm.resetFields(); };
  const requestEdit = (target: Customer) => { closeDetail(); clearActionError(); setEditTarget(target); };
  const requestMerge = (target: Customer) => { clearActionError(); setMergeTarget(target); };
  const cancelMerge = () => setMergeTarget(null);
  const changeStatus = async (row: Customer) => {
    if (!row.revision) throw new Error("客户版本缺失，请刷新列表后重试");
    await customersApi.setStatus(row.id, row.status === "ACTIVE" ? "DISABLED" : "ACTIVE", row.revision);
    appMessage.success(row.status === "ACTIVE" ? "客户已拉黑，历史关系保留" : "客户已解除拉黑");
    await load();
    onStatusChanged?.();
  };
  const { columns, arrangeColumns } = useCustomerColumns({ mobile, fieldConfigResource, fieldDefs, openDetail, requestMerge, changeStatus });

  return {
    activeDefs, actionError: write.error, actionPending: write.pending,
    arrangeColumns, cancelEdit, cancelMerge, closeDetail, clearActionError, columns,
    createOpen, customerStatusOptions, creatorOptions, creatorLabels, detailSelection,
    editForm, editTarget, fieldConfigResource, fieldDefs, form, mergeTarget, requestEdit, requestMerge, changeStatus,
    setCreateOpen, submitCreate, submitEdit, write,
  };
}
