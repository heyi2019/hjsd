import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { Form, Space, Typography } from "antd";
import { ColumnsType } from "antd/es/table";
import { useEffect, useRef, useState } from "react";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { customersApi } from "../../shared/api/customers.api";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { Customer } from "../../shared/api/types/customers";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { useOptionSet } from "../../shared/lib/optionSets";
import { ConfirmButton, PermissionButton, StatusTag } from "../../shared/ui";
import { MoneyText } from "../../shared/ui/MoneyText";
import { appMessage } from "../../shared/ui/appFeedback";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { collectExtras } from "../CustomersPage.fragments";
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

  /** 联系方式单元格直接展示已建档原值。 */
  const renderContact = (row: Customer, field: "phone" | "wechat" | "qq") => {
    return row[field] || "-";
  };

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
        note: (values.note as string) || null,
        extra_values: extraValues,
      });
      appMessage.success("客户已更新");
      setEditTarget(null);
      editForm.resetFields();
      await load();
    });
  };

  const { arrange: arrangeColumns } = useListViewColumns("CUSTOMER");
  const columns: ColumnsType<Customer> = [
    {
      title: "客户编号",
      dataIndex: "customer_no",
      render: (value: string, row) => (
        <Typography.Link
          href="#"
          onClick={(event) => {
            event.preventDefault();
            void openDetail(row);
          }}
        >
          {value}
        </Typography.Link>
      ),
    },
    { title: "名字", dataIndex: "display_name" },
    { title: "手机", key: "phone", render: (_v, row) => renderContact(row, "phone") },
    { title: "微信", key: "wechat", render: (_v, row) => renderContact(row, "wechat") },
    { title: "QQ", key: "qq", render: (_v, row) => renderContact(row, "qq") },
    { title: "状态", dataIndex: "status", render: (v: string, row) => (
      <>
        <StatusTag status={v} optionSet="CUSTOMER_STATUS" />
        {!mobile && <div><Typography.Text type="secondary"><small><span>累计利润</span> {row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} />}</small></Typography.Text></div>}
      </>
    ) },
    { title: "建立时间", dataIndex: "created_at", render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name", render: operatorDisplayName },
    {
      title: "扩展字段",
      key: "extra_values",
      render: (_v, row) => {
        if (!fieldConfigResource.ready) return fieldConfigResource.error ? "字段配置加载失败" : "字段配置加载中";
        const items = buildFormExtraDisplay(row.extra_values, fieldDefs);
        if (items.length === 0) return "-";
        const shown = items.slice(0, 2).map((it) =>
          `${it.label}${it.status === "deleted" ? "（已删除）" : it.status === "inactive" ? "（已停用）" : ""}：${formatExtraDisplayValue(it.value, fieldDefs.find((field) => field.field_key === it.key)?.options)}`);
        return items.length > 2 ? `${shown.join("；")} 等 ${items.length} 项` : shown.join("；");
      },
    },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          {!mobileDetail && <PermissionButton permission="customer.read" size="small" onClick={() => void openDetail(row)}>
            详情
          </PermissionButton>}
          {/* 已合并为终态：仅保留详情入口，不再暴露合并 / 拉黑 / 解除拉黑，避免误判终态可再次流转（L1595）。 */}
          {row.status !== "MERGED" && (
            <>
              <PermissionButton
                permission="customer.merge"
                size="small"
                disabled={row.status !== "ACTIVE"}
                onClick={() => requestMerge(row)}
              >
                合并
              </PermissionButton>
              <ConfirmButton
                popupClassName="customer-status-confirm"
                permission="customer.update"
                size="small"
                title={row.status === "ACTIVE" ? "拉黑该客户" : "解除拉黑"}
                description={row.status === "ACTIVE"
                  ? "拉黑后不可作为新订单参与方；历史订单、分期与需求保留。"
                  : "解除后可重新作为新订单参与方。"}
                danger={row.status === "ACTIVE"}
                onConfirm={async () => {
                  await customersApi.setStatus(row.id, row.status === "ACTIVE" ? "DISABLED" : "ACTIVE");
                  appMessage.success(row.status === "ACTIVE" ? "客户已拉黑，历史关系保留" : "客户已解除拉黑");
                  await load();
                  onStatusChanged?.();
                }}
              >
                {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
              </ConfirmButton>
            </>
          )}
        </Space>
      ),
    },
  ];

  const clearActionError = write.clearError;
  const cancelEdit = () => { clearActionError(); setEditTarget(null); editForm.resetFields(); };
  const closeDetail = () => setDetailSelection(null);
  const requestEdit = (target: Customer) => { closeDetail(); clearActionError(); setEditTarget(target); };
  const requestMerge = (target: Customer) => { clearActionError(); setMergeTarget(target); };
  const cancelMerge = () => setMergeTarget(null);

  return {
    activeDefs, actionError: write.error, actionPending: write.pending,
    arrangeColumns, cancelEdit, cancelMerge, closeDetail, clearActionError, columns,
    createOpen, customerStatusOptions, creatorOptions, detailSelection,
    editForm, editTarget, fieldConfigResource, fieldDefs, form, mergeTarget, requestEdit,
    setCreateOpen, submitCreate, submitEdit, write,
  };
}
