import "../forms/OrderRegistration.css";
import { useScopedEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { RegistrationHistory } from "@/shared/ui/modals/BusinessRegistrationForm";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ExportOutlined, InfoCircleOutlined, StopOutlined } from "@ant-design/icons";
import { Form, Input, type FormInstance } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import type { Account } from "../../../shared/api/types/accounts";
import { normalizeError } from "../../../shared/api/client";
import { appMessage } from "../../../shared/ui/appFeedback";
import { BusinessRegistrationModal, BusinessRegistrationGroup, BusinessRegistrationSection, DataTable, DateField, ErrorBanner, PermissionButton, Select } from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import type { ConsignmentListing } from "./consignment-logic";
import type { SystemOffsaleInput } from "./system-offsale";
import { formatDateTimeMinute } from "../../../shared/lib/format";
import { countCustomFields, formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import "./offsale-modal.css";
import "@h5/business/shared/operations/H5OffsaleModal.css";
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
  const mobile = useH5Viewport();
  const [form] = Form.useForm();
  const accountKey = `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`;
  const write = useKeyedAsyncAction("offsale", accountKey);
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  const session = useRequestSession(accountKey);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const open = Boolean(props.account);
  const { data: employees, error: employeeError, loading: employeesLoading, retry: loadEmployees } =
    useScopedEmployeeOptions(open ? accountKey : undefined);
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
  const initialSelection = useRef<{ key: string; explicit?: string; id?: string } | null>(null);
  if (initialSelection.current?.key !== accountKey || initialSelection.current.explicit !== props.initialListingId) {
    initialSelection.current = {
      key: accountKey,
      explicit: props.initialListingId,
      id: props.initialListingId ?? (!mobile && displayRecords.length === 1 ? displayRecords[0].id : undefined),
    };
  }
  const preferredListingId = initialSelection.current.id;
  const [selectedMode, setSelectedMode] = useState<"PLATFORM" | "SYSTEM">("PLATFORM");
  const fieldConfig = useOrderFormConfig(open ? "INVOID" : undefined);
  const { config, ready: configReady } = fieldConfig;
  const customFieldCount = countCustomFields(config);
  const { labels } = useOrderFormSectionLabels(open ? "INVOID" : undefined);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSelectedMode(preferredListingId === "SYSTEM" ? "SYSTEM" : props.records.length ? "PLATFORM" : canSystemOffsale ? "SYSTEM" : "PLATFORM");
  }, [accountKey, canSystemOffsale, open, preferredListingId]);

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

  const selectedListingId = Form.useWatch("listing_id", form);
  const selectedRecord = displayRecords.find((record) => record.id === selectedListingId);
  const system = selectedMode === "SYSTEM";
  const title = system ? "出库" : "下架";
  const objectLabel = system ? "出库对象" : "下架平台";
  const platformName = selectedRecord?.platformLabel ?? selectedRecord?.platform;
  const icon = system ? <ExportOutlined aria-hidden /> : <StopOutlined aria-hidden />;
  const confirmLabel = mobile && platformName ? `确认${title} · ${platformName}` : `确认${title}`;
  const submitButton = (
    <PermissionButton permission="order.update" danger type="primary" aria-label={confirmLabel}
      className={mobile ? "h5-form-submit" : undefined} loading={submitting} disabled={!configReady} onClick={() => form.submit()}>
      {confirmLabel}
    </PermissionButton>
  );
  const platformHistory = (
    <RegistrationHistory title="已上架平台">
      {!mobile && <div className="offsale-history-heading">已上架平台 <span>共 {displayRecords.length} 条</span></div>}
      <DataTable
        className="offsale-platforms"
        size="small"
        pagination={false}
        h5Summary={["platform", "listedAt", "operator", "actions"]}
        scroll={{ x: "max-content" }}
        rowKey="id"
        onRow={(row: DisplayConsignment) => ({ className: !mobile && row.id === selectedListingId ? "offsale-selected-row" : "" })}
        rows={displayRecords}
        emptyText="暂无可下架的平台"
        columns={[
          { title: "上架平台", dataIndex: "platform", render: (value: string, row: DisplayConsignment) => <>{row.platformLabel ?? value}{!mobile && row.id === selectedListingId && <span className="offsale-selected-badge">已选</span>}</> },
          { title: "上架时间", dataIndex: "listedAt" },
          { title: "操作人", dataIndex: "operator", render: (value?: string) => value || "-" },
          { title: "操作", key: "actions", render: (_: unknown, row: DisplayConsignment) => <PermissionButton permission="order.update" type="link" onClick={() => { form.setFieldValue("listing_id", row.id); setSelectedMode(row.id === "SYSTEM" ? "SYSTEM" : "PLATFORM"); }}>{row.id === selectedListingId ? "✓ 已选择" : row.id === "SYSTEM" ? "选择出库" : "选择下架"}</PermissionButton> },
        ]}
      />
    </RegistrationHistory>
  );
  return (
    <BusinessRegistrationModal
      wrapClassName="inventory-operation-modal offsale-design-modal order-registration-modal"
      h5FormCards
      h5Sheet="adaptive"
      fieldCount={4 + customFieldCount} desktopMinWidth={1200}
      title={!mobile && props.account?.source_order_no ? `${title} · ${props.account.source_order_no}` : title}
      desktopPresentation={{ icon, addCancel: true, hint: system ? "出库后账号将退出库存，订单利润按出库日期核算。" : `仅下架${selectedRecord?.platformLabel ?? selectedRecord?.platform ?? "所选平台"}，账号仍在库存中，不结算利润。` }}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting }}
      open={open}
      destroyOnHidden
      onCancel={close}
      footer={mobile ? null : submitButton}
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
          {props.account ? <InventoryAccountSummary account={props.account} showYuan={!mobile} /> : null}
          {mobile ? (
            <p className="h5-offsale-hint" role="status">
              <InfoCircleOutlined aria-hidden />
              {system ? "出库后账号将退出库存，订单利润按出库日期核算。" : "仅下架所选平台，账号仍在库存中，不结算利润。"}
            </p>
          ) : null}
          {!mobile && <section className="offsale-history-card">{platformHistory}</section>}
          {registrationForm}
          {mobile && platformHistory}
        </>
      )}
    >
      <OffsaleFormInitializer form={form} open={open} accountKey={accountKey} initialListingId={preferredListingId} />
      <FieldConfigBoundary scope="INVOID" state={fieldConfig} labels={labels} keepMounted>
      <BusinessRegistrationSection className="offsale-design-fields" title={`${title}信息`} h5Icon={icon}
        h5Submit={!customFieldCount && submitButton}>
        <BusinessRegistrationGroup className="offsale-fields">
          <CfgItem name="listing_id" label={objectLabel} fixedLabel={mobile ? objectLabel : undefined} rules={[{ required: true, message: `请选择${objectLabel}` }]}>
            <Select
              aria-label={mobile ? objectLabel : "下架平台"}
              placeholder={`请选择${objectLabel}`}
              onChange={(value) => setSelectedMode(value === "SYSTEM" ? "SYSTEM" : "PLATFORM")}
              optionLabelProp="platformName"
              options={displayRecords.map((record) => ({
                value: record.id,
                platformName: record.platformLabel ?? record.platform,
                label: `${record.platformLabel ?? record.platform}（上架于 ${record.listedAt}）`,
              }))}
            />
          </CfgItem>
          <CfgItem name="unlisted_at" label={`${title}时间`} fixedLabel={mobile ? `${title}时间` : undefined} rules={[{ required: true, message: `请选择${title}时间` }]}>
            <DateField aria-label={mobile ? `${title}时间` : "下架时间"} showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" minuteStep={1} />
          </CfgItem>
          <CfgItem name="reason" label={`${title}原因`} fixedLabel={mobile ? `${title}原因` : undefined} rules={[{ required: true, whitespace: true, message: `请填写${title}原因` }]}>
            <Input aria-label={mobile ? `${title}原因` : "下架原因"} placeholder={system ? "请输入出库原因" : "请输入平台下架原因"} />
          </CfgItem>
          <ResponsibleEmployeeSelect key={accountKey} name="operator_user_ids" label="操作人" employees={employees} />
        </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      <CustomFieldSections testIdSuffix="inv-platform-offsale" afterFields={mobile && submitButton} />
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
  );
}
