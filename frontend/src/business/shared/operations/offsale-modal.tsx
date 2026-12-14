import { activeEmployeeList } from "@/shared/lib/referenceOptions";
import { ExportOutlined, StopOutlined } from "@ant-design/icons";
import { Form, Input, type FormInstance } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import type { Account } from "../../../shared/api/types/accounts";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { normalizeError } from "../../../shared/api/client";
import { appMessage } from "../../../shared/ui/appFeedback";
import { BusinessRegistrationModal, BusinessRegistrationGroup, BusinessRegistrationSection, DataTable, DateField, ErrorBanner, PermissionButton, Select } from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import type { ConsignmentListing } from "./consignment-logic";
import type { SystemOffsaleInput } from "./system-offsale";
import { formatDateTimeMinute } from "../../../shared/lib/format";
import { countCustomFields, formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import "./offsale-modal.css";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";

type SystemConsignment = {
  id: "SYSTEM";
  orderId: "SYSTEM";
  orderNo: "ERP";
  platform: "本系统";
  platformLabel?: string;
  price: null;
  listedAt: string;
  operator: string;
};
type DisplayConsignment = ConsignmentListing | SystemConsignment;

function OffsaleFormInitializer({ form, open, accountKey, initialListingId }: {
  form: FormInstance; open: boolean; accountKey: string; initialListingId?: string;
}) {
  useLayoutEffect(() => {
    if (open) form.resetFields();
  }, [form, open, accountKey]);
  useEffect(() => {
    if (open) form.setFieldsValue({ listing_id: initialListingId, unlisted_at: dayjs().second(0).millisecond(0) });
  }, [form, open, accountKey, initialListingId]);
  return null;
}

export function OrderPlatformOffsaleModal(props: {
  account: Account | null;
  records: ConsignmentListing[];
  initialListingId?: string;
  platformOnly?: boolean;
  onClose: () => void;
  onSystemOffsale: (payload: SystemOffsaleInput) => void | Promise<void>;
  onChanged: () => void | Promise<void>;
}) {
  const [form] = Form.useForm();
  const accountKey = `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`;
  const write = useKeyedAsyncAction("offsale", accountKey);
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  const session = useRequestSession(accountKey);
  const employeesRequest = useLatestRequest();
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [employeeData, setEmployeeData] = useState<{ key: string; items: EmployeeOption[] } | null>(null);
  const [employeeError, setEmployeeError] = useState<{ message: string; code?: string } | null>(null);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const employees = employeeData?.key === accountKey ? employeeData.items : [];
  const open = Boolean(props.account);
  const canSystemOffsale = !props.platformOnly && props.account?.inventory_type === "CONSIGNMENT";
  const systemRecord: SystemConsignment | null = canSystemOffsale && props.account
    ? {
      id: "SYSTEM",
      orderId: "SYSTEM",
      orderNo: "ERP",
      platform: "本系统",
      price: null,
      listedAt: formatDateTimeMinute(String(props.account.created_at ?? props.account.buy_date ?? "")),
      operator: props.account.inventory_operator || "-",
    }
    : null;
  const displayRecords: DisplayConsignment[] = systemRecord ? [...props.records, systemRecord] : props.records;
  const [selectedMode, setSelectedMode] = useState<"PLATFORM" | "SYSTEM">("PLATFORM");
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(open ? "INVOID" : undefined);
  const customFieldCount = countCustomFields(config);
  const { labels } = useOrderFormSectionLabels(open ? "INVOID" : undefined);
  const loadEmployees = useCallback(() => {
    const request = employeesRequest.start();
    const token = session.current();
    setEmployeesLoading(true);
    void employeesApi.list().then((items) => {
      if (session.isCurrent(token) && employeesRequest.isCurrent(request)) {
        setEmployeeData({ key: accountKey, items: activeEmployeeList(items) });
        setEmployeeError(null);
      }
    }).catch((cause) => {
      if (session.isCurrent(token) && employeesRequest.isCurrent(request)) setEmployeeError(normalizeError(cause));
    }).finally(() => {
      if (session.isCurrent(token) && employeesRequest.isCurrent(request)) setEmployeesLoading(false);
    });
  }, [accountKey, employeesRequest, session]);

  useLayoutEffect(() => {
    if (!open) setEmployeeData(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSelectedMode(props.records.length ? "PLATFORM" : canSystemOffsale ? "SYSTEM" : "PLATFORM");
    setEmployeeError(null);
    loadEmployees();
    return employeesRequest.invalidate;
  }, [accountKey, canSystemOffsale, employeesRequest, loadEmployees, open, props.initialListingId, session]);

  const submit = async (values: { listing_id: string; unlisted_at?: Dayjs; reason: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) => {
    const account = props.account;
    if (!account || !configReady) return;
    const submittedSession = session.current();
    if (values.listing_id === "SYSTEM") {
      await write.run(async () => {
        setError(null);
        try {
          const draft = idempotency.get(submittedSession);
          await props.onSystemOffsale({ reason: values.reason.trim(), unlisted_at: (values.unlisted_at ?? dayjs(draft.startedAt)).format("YYYY-MM-DDTHH:mm"), operator_user_ids: values.operator_user_ids, form_extra: formExtraOrUndefined(values.form_extra), idempotencyKey: draft.key });
          if (session.isCurrent(submittedSession)) {
            form.resetFields();
            close();
          }
        } catch (cause) {
          const error = normalizeError(cause);
          if (session.isCurrent(submittedSession)) setError(error);
          else appMessage.error(`${account.source_order_no ?? `账号 ${account.id}`}：${error.message}`);
        }
      });
      return;
    }
    const selected = props.records.find((record) => record.id === values.listing_id);
    if (!selected) {
      setError({ message: "该上架记录已不存在，请重新选择下架平台" });
      return;
    }
    await write.run(async () => {
      setError(null);
      try {
        const draft = idempotency.get(submittedSession);
        const unlistedAt = values.unlisted_at ?? dayjs(draft.startedAt);
        await ordersApi.postEvent(selected.orderId, {
          event_type: "OPERATE",
          operation_type: "UNLIST",
          occurred_on: unlistedAt.format("YYYY-MM-DD"),
          reason: values.reason.trim(),
          operator_user_ids: values.operator_user_ids,
          form_extra: {
            ...formExtraOrUndefined(values.form_extra),
            consignment_event_id: selected.eventId,
            consignment_platforms: [selected.platform],
            platform_unlisted_at: unlistedAt.format("YYYY-MM-DDTHH:mm"),
            platform_unlist_scope: "PLATFORM",
          },
        }, draft.key);
        appMessage.success(`${selected.platformLabel ?? selected.platform} 已下架，账号仍保留在 ERP 库存`);
        if (session.isCurrent(submittedSession)) {
          form.resetFields();
          close();
        }
        void Promise.resolve().then(() => props.onChanged())
          .catch(() => appMessage.warning("已下架，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) setError(error);
        else appMessage.error(`${account.source_order_no ?? `账号 ${account.id}`}：${error.message}`);
      }
    });
  };

  const close = () => {
    session.invalidate();
    props.onClose();
  };

  return (
    <BusinessRegistrationModal
      wrapClassName="inventory-operation-modal"
      fieldCount={4 + customFieldCount} width={customFieldCount <= 11 ? 900 : customFieldCount <= 15 ? 1080 : 1200}
      title={selectedMode === "SYSTEM" ? "出库" : "下架"}
      desktopPresentation={{ icon: selectedMode === "SYSTEM" ? <ExportOutlined aria-hidden /> : <StopOutlined aria-hidden />, addCancel: true }}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting }}
      open={open}
      destroyOnHidden
      onCancel={close}
      footer={
          <PermissionButton permission="order.update" danger type="primary" aria-label={selectedMode === "SYSTEM" ? "确认出库" : "确认下架"} loading={submitting} disabled={!configReady} onClick={() => form.submit()}>
            {selectedMode === "SYSTEM" ? "确认出库" : "确认下架"}
          </PermissionButton>
      }
      formProps={{
        className: "offsale-form",
        scope: "INVOID",
        form,
        onFinish: submit,
        disabled: submitting,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={error} />
          <ErrorBanner error={employeeError} onRetry={loadEmployees} retrying={employeesLoading} />
          {props.account ? <InventoryAccountSummary account={props.account} /> : null}
          <p className="muted">寄售平台下架只关闭所选平台，不结算利润；本系统下架使账号退出库存，并按本系统下架日期核算订单利润。</p>
          <FieldConfigContext.Provider value={config}>
            {registrationForm}
          </FieldConfigContext.Provider>
          <DataTable
            size="small"
            pagination={false}
            scroll={{ x: "max-content" }}
            rowKey="id"
            rows={displayRecords}
            page={1}
            pageSize={10}
            total={displayRecords.length}
            onPageChange={() => undefined}
            emptyText="暂无可下架的平台"
            columns={[
              { title: "上架平台", dataIndex: "platform", render: (value: string, row: DisplayConsignment) => row.platformLabel ?? value },
              { title: "上架时间", dataIndex: "listedAt" },
              { title: "操作人", dataIndex: "operator", render: (value?: string) => value || "-" },
              { title: "操作", key: "actions", render: (_: unknown, row: DisplayConsignment) => <PermissionButton permission="order.update" type="link" onClick={() => { form.setFieldValue("listing_id", row.id); setSelectedMode(row.id === "SYSTEM" ? "SYSTEM" : "PLATFORM"); }}>{row.id === "SYSTEM" ? "选择出库" : "选择下架"}</PermissionButton> },
            ]}
          />
        </>
      )}
    >
      <OffsaleFormInitializer form={form} open={open} accountKey={accountKey} initialListingId={props.initialListingId} />
      <FieldConfigStatus scope="INVOID" ready={configReady} error={configError} retry={retryConfig} />
      <BusinessRegistrationSection title="下架信息">
        <BusinessRegistrationGroup className="offsale-fields">
          <CfgItem name="listing_id" label="下架平台" rules={[{ required: true, message: "请选择下架平台" }]}>
            <Select
              aria-label="下架平台"
              placeholder="请选择要下架的平台"
              onChange={(value) => setSelectedMode(value === "SYSTEM" ? "SYSTEM" : "PLATFORM")}
              options={displayRecords.map((record) => ({ value: record.id, label: `${record.platformLabel ?? record.platform}（上架于 ${record.listedAt}）` }))}
            />
          </CfgItem>
          <CfgItem name="unlisted_at" label="下架时间" rules={[{ required: true, message: "请选择下架时间" }]}>
            <DateField aria-label="下架时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" minuteStep={1} />
          </CfgItem>
          <CfgItem name="reason" label="下架原因" rules={[{ required: true, whitespace: true, message: "请填写下架原因" }]}>
            <Input aria-label="下架原因" placeholder="请输入平台下架原因" />
          </CfgItem>
          <ResponsibleEmployeeSelect key={accountKey} name="operator_user_ids" label="操作人" employees={employees} />
        </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      <SectionLabelsContext.Provider value={labels}><CustomFieldSections testIdSuffix="inv-platform-offsale" /></SectionLabelsContext.Provider>
    </BusinessRegistrationModal>
  );
}
