import { OpeningStatus, useOpeningWait } from "@/shared/ui/modals/ModalLoading";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { OrderPlatformOffsaleModal } from "@/business/shared/ledgerForms";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { useConsignmentListings, type ListedPlatform } from "./useConsignmentListings";
import { editListing, newListing, type ListingInput } from "./consignmentRequests";
import { RegistrationActions, RegistrationHistory, RegistrationHistoryTitle } from "@/shared/ui/modals/BusinessRegistrationForm";
import { useModalDiscard } from "@/shared/ui/modals/useModalDiscard";
import { useScopedEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useSession } from "@/shared/state/session";
import { TagOutlined } from "@ant-design/icons";
import { appMessage } from "@/shared/ui/appFeedback";
/** 库存账号寄售：每次只登记一个中介平台及其实际上架时间。 */
import { Form, Space } from "antd";
import dayjs from "dayjs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { Account } from "@/shared/api/types/accounts";
import { normalizeError } from "@/shared/api/client";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { BusinessRegistrationModal, BusinessRegistrationSection, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, Select } from "@/shared/ui";
import { moneyRules } from "@/shared/lib/validators";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { CustomFieldSections } from "@/shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "@/shared/forms/configurable-field/context";
import { EmployeeSelectControl, ResponsibleEmployeeSelect } from "@/shared/forms/ResponsibleEmployeeSelect";
import { InventoryAccountSummary } from "../../inventory/InventoryAccountSummary";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { countCustomFields } from "@/shared/lib/formExtra";
import { availableConsignmentPlatforms } from "./consignment-logic";
import "./consignment-modal.css";
import "@/shared/ui/AdaptiveFormGrid/MoneyInput.css";

export function OrderConsignmentModal(props: {
  account: Account | null;
  orderId?: number | null;
  initialDetail?: AccountExecutionDetail;
  onClose: () => void;
  onCreated: (account: Account, orderId: number) => void | Promise<void>;
}) {
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const actionKey = `${props.account?.id ?? "closed"}:${props.orderId ?? props.account?.source_order_id ?? "none"}`;
  const write = useKeyedAsyncAction("consignment", actionKey);
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  const [editTarget, setEditTarget] = useState<ListedPlatform | null>(null);
  const registrationChanged = useRef(false);
  const editChanged = useRef(false);
  const [editForm] = Form.useForm();
  const [offsaleTarget, setOffsaleTarget] = useState<{ listing: ListedPlatform; sessionToken: number } | null>(null);
  const initializedPlatformKey = useRef<string | null>(null);
  const mobile = useH5Viewport();
  const { can } = useSession();
  const editRegion = useRef<HTMLElement>(null);
  const session = useRequestSession(actionKey);
  const [form] = Form.useForm();
  const open = Boolean(props.account);
  const { listed, listingReady, listingLoading, listingError, sourceOrderId, reloadListed } =
    useConsignmentListings(actionKey, open, props.orderId ?? props.account?.source_order_id ?? null, form, props.initialDetail);
  const { triggerId } = useInlineEditorFocus(mobile, editTarget ? encodeURIComponent(editTarget.id) : null, submitting || listingLoading, editRegion);
  const { data: employees, error: employeeError, loading: employeesLoading, retry: loadEmployees } =
    useScopedEmployeeOptions(open ? actionKey : undefined);
  const fieldConfig = useOrderFormConfig(open ? "CONSIGN" : undefined);
  const { config, ready: configReady } = fieldConfig;
  const customFieldCount = countCustomFields(config);
  const { labels } = useOrderFormSectionLabels(open ? "CONSIGN" : undefined);
  const platformResource = useOptionSetResource("INTERMEDIARY_PLATFORM", open);
  const platforms = platformResource.options ?? [];
  const availablePlatforms = availableConsignmentPlatforms(platforms, listed);

  const canSelectPlatform = availablePlatforms.some(option => !option.disabled);

  useLayoutEffect(() => {
    setError(null);
    initializedPlatformKey.current = null;
    registrationChanged.current = false;
    editChanged.current = false;
    setOffsaleTarget(null);
    setEditTarget(null);
    if (!open) return;
    form.resetFields();
    form.setFieldsValue({ listed_at: dayjs().second(0).millisecond(0) });
  }, [actionKey, form, open]);

  useEffect(() => {
    if (!open || !listingReady || !platformResource.options || initializedPlatformKey.current === actionKey) return;
    initializedPlatformKey.current = actionKey;
    const choice = availableConsignmentPlatforms(platformResource.options, listed).find((item) => item.is_default && !item.disabled);
    if (choice && !form.isFieldTouched("platform_ids") && form.getFieldValue("platform_ids") == null) form.setFieldValue("platform_ids", choice.value);
  }, [actionKey, form, listed, listingReady, open, platformResource.options]);

  const submit = async (values: ListingInput) => {
    const account = props.account;
    if (editTarget || !can("order.event.post") || !account || !configReady || platformResource.loading || platformResource.error || listingLoading || listingError || !listingReady) return;
    if (!availablePlatforms.some(option => !option.disabled && option.value === values.platform_ids)) {
      form.setFields([{ name: "platform_ids", errors: ["该平台已不可选，请重新选择寄售平台"] }]);
      return;
    }
    if (!sourceOrderId) {
      setError({ message: "当前账号没有可关联的来源订单，无法登记寄售" });
      return;
    }
    const orderId = sourceOrderId;
    const submittedSession = session.current();
    await write.run(async () => {
      setError(null);
      try {
        const draft = idempotency.get(submittedSession);
        const platformLabel = platforms.find((item) => item.value === values.platform_ids)?.label ?? values.platform_ids;
        await ordersApi.postEvent(orderId, newListing(values, draft.startedAt), draft.key);
        appMessage.success(`${platformLabel} 已上架，账号仍保持在库`);
        if (session.isCurrent(submittedSession)) {
          close();
        }
        void Promise.resolve().then(() => props.onCreated(account, orderId))
          .catch(() => appMessage.warning("已上架，但页面刷新失败，请手动刷新"));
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

  const { requestClose, confirmation } = useModalDiscard(open, submitting, close,
    () => registrationChanged.current || Boolean(editTarget && editChanged.current), actionKey);

  const startEdit = (row: ListedPlatform) => {
    if (!row.event) return;
    setError(null);
    editChanged.current = false;
    editForm.resetFields();
    editForm.setFieldsValue({ platform: row.platform, price: row.price == null ? "" : String(row.price), listedAt: dayjs(row.listedAt), operatorIds: row.event.operator_user_ids ?? [] });
    setEditTarget(row);
  };

  const saveEdit = async () => {
    const row = editTarget;
    const account = props.account;
    if (!row?.event || !account || submitting) return;
    const token = session.current();
    const event = row.event;
    try {
      const values = await editForm.validateFields();
      if (!session.isCurrent(token)) return;
      await write.run(async () => {
        setError(null);
        try {
          await ordersApi.updateExecution(row.orderId, editListing(event, values));
          if (session.isCurrent(token)) {
            setEditTarget(null);
            await reloadListed(row.orderId);
          }
          void Promise.resolve().then(() => props.onCreated(account, row.orderId)).catch(() => appMessage.warning("已保存，但页面刷新失败，请手动刷新"));
          appMessage.success("寄售记录已保存");
        } catch (cause) {
          if (session.isCurrent(token)) setError(normalizeError(cause));
          else appMessage.error(`寄售记录保存失败：${normalizeError(cause).message}`);
        }
      });
    } catch (cause) {
      if (!(cause && typeof cause === "object" && "errorFields" in cause) && session.isCurrent(token)) setError(normalizeError(cause));
    }
  };

  const submitButton = (
    <PermissionButton permission="order.event.post" type="primary" aria-label="确认上架" loading={submitting}
      className={mobile ? "h5-form-submit" : undefined} onClick={() => form.submit()}
      disabled={!canSelectPlatform || Boolean(editTarget) || !configReady || platformResource.loading || Boolean(platformResource.error)
        || listingLoading || Boolean(listingError) || !listingReady}>
      确认上架
    </PermissionButton>
  );
  const waiting = useOpeningWait(open ? actionKey : undefined,
    listingLoading || platformResource.loading || (!configReady && !fieldConfig.error), "CONSIGN");
  if (waiting) return <OpeningStatus title={"登记寄售"} onCancel={close} />;
  return (<>
    <BusinessRegistrationModal
      wrapClassName={mobile ? "inventory-operation-modal" : "inventory-operation-modal consignment-modal"}
      fieldCount={4 + customFieldCount}
      desktopMinWidth={900}
      h5FormCards
      title="登记寄售"
      desktopPresentation={{ icon: <TagOutlined aria-hidden /> }}
      cancelButtonProps={{ disabled: submitting }}
      open={open && !offsaleTarget}
      destroyOnHidden
      ownDiscardCheck
      onCancel={requestClose}
      footer={null}
      formProps={{
        className: "consignment-compact-form",
        scope: "CONSIGN",
        form,
        disabled: submitting,
        onFinish: submit,
        onValuesChange: () => { registrationChanged.current = true; },
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={error} />
          <ErrorBanner error={employeeError} onRetry={loadEmployees} retrying={employeesLoading} />
          <ErrorBanner error={platformResource.error} onRetry={platformResource.retry} retrying={platformResource.loading} />
          <ErrorBanner error={listingError} onRetry={sourceOrderId != null ? () => void reloadListed(sourceOrderId) : undefined} retrying={listingLoading} />
          <InventoryAccountSummary account={props.account} />
          {registrationForm}
        </>
      )}
    >
      <FieldConfigBoundary scope="CONSIGN" state={fieldConfig} labels={labels} keepMounted>
      <BusinessRegistrationSection className="consignment-fields" title="寄售信息" h5Icon={<TagOutlined />} h5Submit={!customFieldCount && submitButton}
        description="每次确认只登记一个平台；可继续选择下一个平台并填写其上架时间。">
      <CfgItem
        name="platform_ids"
        label="寄售平台"
        rules={[{ required: true, message: "请选择寄售平台" }]}
      >
        {listingReady && !listingLoading && !listingError && !platformResource.loading && !platformResource.error && platforms.length > 0 && !canSelectPlatform ? (
          <span className="muted">{availablePlatforms.length ? "当前没有可选择的寄售平台" : "当前平台均已上架"}</span>
        ) : platforms.length ? (
          <Select
            aria-label="寄售平台"
            disabled={!listingReady || submitting}
            placeholder="请选择本次上架的平台"
            options={availablePlatforms}
            popupMatchSelectWidth
            classNames={{ popup: { root: "consignment-platform-pop" } }}
          />
        ) : platformResource.loading ? <DetailLoading compact message="寄售平台加载中" /> : platformResource.error ? <span className="muted">寄售平台暂不可用</span> : (
          <span className="muted">暂无可用寄售平台，请先在中介业务配置中维护经手平台</span>
        )}
      </CfgItem>
      <CfgItem name="consignment_price" label="寄售价格" rules={moneyRules("寄售价格")}>
        <MoneyInput
          aria-label="寄售价格"
          placeholder="本次挂牌价，选填"
        />
      </CfgItem>
      <CfgItem name="listed_at" label="上架时间" rules={[{ required: true, message: "请选择上架时间" }]}>
        <DateField aria-label="上架时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" minuteStep={1} />
      </CfgItem>
      <ResponsibleEmployeeSelect key={actionKey} name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationSection>
      <CustomFieldSections testIdSuffix="inventory-consignment" afterFields={mobile && submitButton} />
      {!mobile && <RegistrationActions busy={submitting}>{submitButton}</RegistrationActions>}
      <RegistrationHistory title="已上架平台">
        <section ref={editRegion} className="consignment-history" aria-label="已上架记录">
          {!mobile && <RegistrationHistoryTitle title="已上架平台" />}
          <Form form={editForm} component={false} disabled={submitting} onValuesChange={() => { editChanged.current = true; }}>
          <DataTable<ListedPlatform> loadFailed={Boolean(listingError)}
            className="inventory-consignment-records-table"
            size="small"
            loading={listingLoading}
            pagination={false}
            rowKey="id"
            rows={listed}
            scroll={listed.length > 5 ? { x: "max-content", y: 180 } : { x: "max-content" }}
            emptyText={listingError || !listingReady ? "上架记录不可用，请重新加载" : "暂无上架记录"}
            columns={[
              { title: "上架平台", dataIndex: "platform", width: 140, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="platform" rules={[{ required: true, message: "请选择平台" }]}><Select aria-label="编辑上架平台" disabled={!listingReady} options={[{ value: row.platform, label: row.platformLabel ?? row.platform }, ...availablePlatforms]} /></Form.Item> : row.platformLabel ?? value },
              { title: "寄售价格", dataIndex: "price", width: 120, align: mobile ? "left" : "right", render: (value: number | string | null, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="price" rules={moneyRules("寄售价格")}><MoneyInput aria-label="编辑寄售价格" /></Form.Item> : value == null ? "-" : <MoneyText value={value} tone="plain" /> },
              { title: "上架时间", dataIndex: "listedAt", width: 210, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="listedAt" rules={[{ required: true, message: "请选择时间" }]}><DateField aria-label="编辑上架时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" minuteStep={1} /></Form.Item> : value },
              { title: "操作人", dataIndex: "operator", width: 120, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="operatorIds"><EmployeeSelectControl aria-label="编辑上架操作人" mode="multiple" employees={employees} /></Form.Item> : value },
              ...(can("order.update") ? [{
                title: "操作", key: "actions", width: 100,
                render: (_: unknown, row: ListedPlatform) => editTarget?.id === row.id ? (
                  <Space className="consignment-record-actions h5-inline-actions" size={8}>
                    <PermissionButton permission="order.update" type="link" size="small" loading={submitting} onClick={() => void saveEdit()}>保存</PermissionButton>
                    <PermissionButton permission="order.update" type="link" size="small" disabled={submitting} onClick={() => { setEditTarget(null); setError(null); }}>取消</PermissionButton>
                  </Space>
                ) : (
                  <Space className="consignment-record-actions h5-inline-actions" size={8}>
                    <PermissionButton id={triggerId(encodeURIComponent(row.id))} permission="order.update" type="link" size="small" disabled={!row.event || Boolean(editTarget) || submitting} onClick={() => startEdit(row)}>编辑</PermissionButton>
                    <PermissionButton className="consignment-offsale" permission="order.update" type="link" size="small" disabled={Boolean(editTarget) || submitting} onClick={() => setOffsaleTarget({ listing: row, sessionToken: session.current() })}>下架</PermissionButton>
                  </Space>
                ),
              }] : []),
            ]}
          />
          </Form>
        </section>
      </RegistrationHistory>
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
    {confirmation}
    {offsaleTarget && <OrderPlatformOffsaleModal
      account={offsaleTarget ? props.account : null}
      records={offsaleTarget ? [offsaleTarget.listing] : []}
      initialListingId={offsaleTarget?.listing.id}
      onClose={() => setOffsaleTarget(null)}
      onChanged={async () => {
        const account = props.account;
        const orderId = sourceOrderId;
        if (!account || orderId == null || !offsaleTarget) return;
        if (session.isCurrent(offsaleTarget.sessionToken)) await reloadListed(orderId);
        await props.onCreated(account, orderId);
      }}
    />}
  </>);
}
