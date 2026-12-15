import { activeEmployeeList } from "@/shared/lib/referenceOptions";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useSession } from "@/shared/state/session";
import { TagOutlined } from "@ant-design/icons";
import { appMessage } from "../../../shared/ui/appFeedback";
/** 库存账号寄售：每次只登记一个中介平台及其实际上架时间。 */
import { Form, Space } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import type { Account } from "../../../shared/api/types/accounts";
import type { EmployeeOption } from "../../../shared/api/types/org";
import type { AccountExecutionEvent } from "../../../shared/api/types/account-execution";
import { normalizeError } from "../../../shared/api/client";
import { useOptionSetResource } from "../../../shared/lib/optionSets";
import { BusinessRegistrationModal, BusinessRegistrationSection, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, Select } from "../../../shared/ui";
import { moneyRules } from "../../../shared/lib/validators";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { EmployeeSelectControl, ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { countCustomFields, formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { availableConsignmentPlatforms, consignmentListings, type ConsignmentListing } from "./consignment-logic";
import { OrderPlatformOffsaleModal } from "./offsale-modal";
import "./consignment-modal.css";
import "../../../shared/ui/AdaptiveFormGrid/MoneyInput.css";

type ListedPlatform = ConsignmentListing & { operator: string; event?: AccountExecutionEvent };

export function OrderConsignmentModal(props: {
  account: Account | null;
  orderId?: number | null;
  onClose: () => void;
  onCreated: (account: Account, orderId: number) => void | Promise<void>;
}) {
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const actionKey = `${props.account?.id ?? "closed"}:${props.orderId ?? props.account?.source_order_id ?? "none"}`;
  const write = useKeyedAsyncAction("consignment", actionKey);
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  const [listed, setListed] = useState<ListedPlatform[]>([]);
  const [editTarget, setEditTarget] = useState<ListedPlatform | null>(null);
  const [editForm] = Form.useForm();
  const [offsaleTarget, setOffsaleTarget] = useState<{ listing: ListedPlatform; sessionToken: number } | null>(null);
  const [listingReady, setListingReady] = useState(false);
  const listingKey = useRef<string | null>(null);
  const initializedPlatformKey = useRef<string | null>(null);
  const [listingLoading, setListingLoading] = useState(false);
  const mobile = useH5Viewport();
  const { can } = useSession();
  const editRegion = useRef<HTMLElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editTarget ? encodeURIComponent(editTarget.id) : null, submitting || listingLoading, editRegion);
  const [listingError, setListingError] = useState<{ message: string; code?: string } | null>(null);
  const requestGeneration = useLatestRequest();
  const employeesRequest = useLatestRequest();
  const session = useRequestSession(actionKey);
  const [employeeData, setEmployeeData] = useState<{ key: string; items: EmployeeOption[] } | null>(null);
  const [employeeError, setEmployeeError] = useState<{ message: string; code?: string } | null>(null);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const employees = employeeData?.key === actionKey ? employeeData.items : [];
  const [sourceOrderId, setSourceOrderId] = useState<number | null>(props.orderId ?? props.account?.source_order_id ?? null);
  const [form] = Form.useForm();
  const open = Boolean(props.account);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(open ? "CONSIGN" : undefined);
  const customFieldCount = countCustomFields(config);
  const { labels } = useOrderFormSectionLabels(open ? "CONSIGN" : undefined);
  const platformResource = useOptionSetResource("INTERMEDIARY_PLATFORM", open);
  const platforms = platformResource.options ?? [];
  const availablePlatforms = availableConsignmentPlatforms(platforms, listed);
  const loadEmployees = useCallback(() => {
    const employeeToken = employeesRequest.start();
    const sessionToken = session.current();
    setEmployeesLoading(true);
    void employeesApi.list().then((items) => {
      if (session.isCurrent(sessionToken) && employeesRequest.isCurrent(employeeToken)) {
        setEmployeeData({ key: actionKey, items: activeEmployeeList(items) });
        setEmployeeError(null);
      }
    }).catch((cause) => {
      if (session.isCurrent(sessionToken) && employeesRequest.isCurrent(employeeToken)) setEmployeeError(normalizeError(cause));
    }).finally(() => {
      if (session.isCurrent(sessionToken) && employeesRequest.isCurrent(employeeToken)) setEmployeesLoading(false);
    });
  }, [actionKey, employeesRequest, session]);

  const refreshListed = async (orderId: number, generation: number) => {
    const detail = await ordersApi.executionDetail(orderId, { fresh: true });
    if (!requestGeneration.isCurrent(generation)) return;
    const sourceOrder = detail.orders.find((order) => order.order_id === orderId);
    setSourceOrderId(sourceOrder?.order_id ?? null);
    const current = detail.account.status === "VOID" || !sourceOrder ? [] : consignmentListings([sourceOrder]).map((item) => ({ ...item, operator: item.operator || "-", event: sourceOrder.events.find((event) => event.id === item.eventId) }));
    setListed(current);
    if (current.some((item) => item.platform === form.getFieldValue("platform_ids"))) form.setFieldValue("platform_ids", undefined);
    listingKey.current = actionKey;
    setListingReady(Boolean(sourceOrder) && detail.account.status !== "VOID");
  };

  const reloadListed = async (orderId: number): Promise<void> => {
    const generation = requestGeneration.start();
    setListingLoading(true);
    try {
      await refreshListed(orderId, generation);
      if (requestGeneration.isCurrent(generation)) setListingError(null);
    } catch (cause) {
      if (requestGeneration.isCurrent(generation)) setListingError(normalizeError(cause));
    } finally {
      if (requestGeneration.isCurrent(generation)) setListingLoading(false);
    }
  };

  useLayoutEffect(() => {
    listingKey.current = null;
    initializedPlatformKey.current = null;
    setOffsaleTarget(null);
    setEditTarget(null);
    if (!open) {
      setEmployeeData(null);
      return;
    }
    form.resetFields();
    form.setFieldsValue({ listed_at: dayjs().second(0).millisecond(0) });
  }, [actionKey, form, open]);

  useEffect(() => {
    if (!open || !listingReady || listingKey.current !== actionKey || !platformResource.options || initializedPlatformKey.current === actionKey) return;
    initializedPlatformKey.current = actionKey;
    const choice = availableConsignmentPlatforms(platformResource.options, listed).find((item) => item.is_default && !item.disabled);
    if (choice && !form.isFieldTouched("platform_ids") && form.getFieldValue("platform_ids") == null) form.setFieldValue("platform_ids", choice.value);
  }, [actionKey, form, listed, listingReady, open, platformResource.options]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setListingError(null);
    setListed([]);
    setListingReady(false);
    setSourceOrderId(props.orderId ?? props.account?.source_order_id ?? null);
    setEmployeeError(null);
    loadEmployees();
    const orderId = props.orderId ?? props.account?.source_order_id;
    if (orderId != null) void reloadListed(orderId);
    return () => { requestGeneration.invalidate(); employeesRequest.invalidate(); };
  }, [actionKey, employeesRequest, form, loadEmployees, open, requestGeneration, session]);

  const submit = async (values: { platform_ids?: string; consignment_price?: string | null; listed_at?: Dayjs; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) => {
    const account = props.account;
    if (!account || !configReady || platformResource.loading || platformResource.error || listingLoading || listingError || !listingReady || listingKey.current !== actionKey) return;
    if (!values.platform_ids) return;
    if (!sourceOrderId) {
      setError({ message: "当前账号没有可关联的来源订单，无法登记寄售" });
      return;
    }
    const price = values.consignment_price ?? undefined;
    const orderId = sourceOrderId;
    const submittedSession = session.current();
    await write.run(async () => {
      setError(null);
      try {
        const draft = idempotency.get(submittedSession);
        const listedAt = values.listed_at ?? dayjs(draft.startedAt);
        const platformLabel = platforms.find((item) => item.value === values.platform_ids)?.label ?? values.platform_ids;
        await ordersApi.postEvent(orderId, {
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          occurred_on: listedAt.format("YYYY-MM-DD"),
          operator_user_ids: values.operator_user_ids,
          form_extra: {
            ...formExtraOrUndefined(values.form_extra),
            consignment_platforms: [values.platform_ids],
            ...(price === undefined ? {} : { consignment_price: price }),
            listed_at: listedAt.format("YYYY-MM-DDTHH:mm"),
          },
        }, draft.key);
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

  const startEdit = (row: ListedPlatform) => {
    if (!row.event) return;
    setError(null);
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
          const extra: Record<string, unknown> = { ...(event.form_extra ?? {}), consignment_platforms: [values.platform] };
          if (values.price === "" || values.price == null) delete extra.consignment_price;
          else extra.consignment_price = values.price;
          const occurredAt = values.listedAt.format("YYYY-MM-DDTHH:mm:ss");
          const oldTime = event.occurred_at ?? "";
          const timeChanged = oldTime && dayjs(oldTime).format("YYYY-MM-DDTHH:mm") !== values.listedAt.format("YYYY-MM-DDTHH:mm");
          if (timeChanged) extra.listed_at = occurredAt;
          const operatorsChanged = JSON.stringify(values.operatorIds ?? []) !== JSON.stringify(event.operator_user_ids ?? []);
          await ordersApi.updateExecution(row.orderId, { profile: {}, expected_profile: {}, events: [{
            id: event.id, expected_amount: event.amount, amount: event.amount,
            note: event.note ?? null,
            expected: { note: event.note ?? null, form_extra: event.form_extra ?? {}, ...(timeChanged ? { occurred_at: oldTime } : {}), ...(operatorsChanged ? { operator_user_ids: event.operator_user_ids ?? [] } : {}) },
            form_extra: extra, ...(timeChanged ? { occurred_at: occurredAt } : {}), ...(operatorsChanged ? { operator_user_ids: values.operatorIds } : {}),
          }] });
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

  return (<>
    <BusinessRegistrationModal
      wrapClassName="inventory-operation-modal"
      fieldCount={4 + customFieldCount}
      width={900}
      h5Card
      title="登记寄售"
      desktopPresentation={{ icon: <TagOutlined aria-hidden />, addCancel: !editTarget }}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting }}
      open={open && !offsaleTarget}
      destroyOnHidden
      onCancel={close}
      footer={
          <PermissionButton permission="order.create" type="primary" aria-label="确认上架" loading={submitting} disabled={Boolean(editTarget) || !configReady || platformResource.loading || Boolean(platformResource.error) || listingLoading || Boolean(listingError) || !listingReady || listingKey.current !== actionKey} onClick={() => form.submit()}>
            确认上架
          </PermissionButton>
      }
      formProps={{
        className: "consignment-compact-form",
        scope: "CONSIGN",
        form,
        disabled: submitting,
        onFinish: submit,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={error} />
          <ErrorBanner error={employeeError} onRetry={loadEmployees} retrying={employeesLoading} />
          <ErrorBanner error={platformResource.error} onRetry={platformResource.retry} retrying={platformResource.loading} />
          <ErrorBanner error={listingError} onRetry={sourceOrderId != null ? () => void reloadListed(sourceOrderId) : undefined} retrying={listingLoading} />
          <InventoryAccountSummary account={props.account} />
          <FieldConfigContext.Provider value={config}>
            {registrationForm}
          </FieldConfigContext.Provider>
        </>
      )}
    >
      <FieldConfigStatus scope="CONSIGN" ready={configReady} error={configError} retry={retryConfig} />
      <BusinessRegistrationSection className="consignment-fields" title="寄售信息" description="每次确认只登记一个平台；可继续选择下一个平台并填写其上架时间。">
      <CfgItem
        name="platform_ids"
        label="寄售平台"
        rules={[{ required: true, message: "请选择寄售平台" }]}
      >
        {platforms.length ? (
          <Select
            aria-label="寄售平台"
            disabled={!listingReady || submitting}
            placeholder="请选择本次上架的平台"
            options={availablePlatforms}
            notFoundContent="当前平台均已上架"
            popupMatchSelectWidth
            classNames={{ popup: { root: "consignment-platform-pop" } }}
          />
        ) : platformResource.loading ? <span className="muted">寄售平台加载中</span> : platformResource.error ? <span className="muted">寄售平台暂不可用</span> : (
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
      <section ref={editRegion} aria-label="已上架记录">
        <Form form={editForm} component={false} disabled={submitting}>
        <DataTable<ListedPlatform> loadFailed={Boolean(listingError)}
          className="inventory-consignment-records-table"
          size="small"
          loading={listingLoading}
          pagination={false}
          rowKey="id"
          rows={listed}
          page={1}
          pageSize={10}
          total={listed.length}
          onPageChange={() => undefined}
          scroll={listed.length > 5 ? { x: "max-content", y: 180 } : { x: "max-content" }}
          emptyText={listingError || !listingReady ? "上架记录不可用，请重新加载" : "暂无上架记录"}
          columns={[
            { title: "上架平台", dataIndex: "platform", width: 140, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="platform" rules={[{ required: true, message: "请选择平台" }]}><Select aria-label="编辑上架平台" options={[{ value: row.platform, label: row.platformLabel ?? row.platform }, ...availablePlatforms]} /></Form.Item> : row.platformLabel ?? value },
            { title: "寄售价格", dataIndex: "price", width: 120, align: mobile ? "left" : "right", render: (value: number | string | null, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="price" rules={moneyRules("寄售价格")}><MoneyInput aria-label="编辑寄售价格" /></Form.Item> : value == null ? "-" : <MoneyText value={value} tone="plain" /> },
            { title: "上架时间", dataIndex: "listedAt", width: 210, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="listedAt" rules={[{ required: true, message: "请选择时间" }]}><DateField aria-label="编辑上架时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" minuteStep={1} /></Form.Item> : value },
            { title: "操作人", dataIndex: "operator", width: 120, render: (value: string, row: ListedPlatform) => editTarget?.id === row.id ? <Form.Item name="operatorIds"><EmployeeSelectControl aria-label="编辑上架操作人" mode="multiple" employees={employees} /></Form.Item> : value },
            ...(mobile || can("order.update") ? [{
              title: "操作", key: "actions", width: 100,
              render: (_: unknown, row: ListedPlatform) => editTarget?.id === row.id ? (
                <Space className="consignment-record-actions" size={8}>
                  <PermissionButton permission="order.update" type="link" size="small" loading={submitting} onClick={() => void saveEdit()}>保存</PermissionButton>
                  <PermissionButton permission="order.update" type="link" size="small" disabled={submitting} onClick={() => { setEditTarget(null); setError(null); }}>取消</PermissionButton>
                </Space>
              ) : (
                <Space className="consignment-record-actions" size={8}>
                  <PermissionButton id={triggerId(encodeURIComponent(row.id))} permission="order.update" type="link" size="small" disabled={!row.event || Boolean(editTarget) || submitting} onClick={() => startEdit(row)}>编辑</PermissionButton>
                  <PermissionButton permission="order.update" type="link" size="small" disabled={Boolean(editTarget) || submitting} onClick={() => setOffsaleTarget({ listing: row, sessionToken: session.current() })}>下架</PermissionButton>
                </Space>
              ),
            }] : []),
          ]}
        />
        </Form>
      </section>
      <SectionLabelsContext.Provider value={labels}><CustomFieldSections testIdSuffix="inventory-consignment" /></SectionLabelsContext.Provider>
    </BusinessRegistrationModal>
    <OrderPlatformOffsaleModal
      account={offsaleTarget ? props.account : null}
      records={offsaleTarget ? [offsaleTarget.listing] : []}
      initialListingId={offsaleTarget?.listing.id}
      platformOnly
      onClose={() => setOffsaleTarget(null)}
      onSystemOffsale={() => { throw new Error("此入口仅支持平台下架"); }}
      onChanged={async () => {
        const account = props.account;
        const orderId = sourceOrderId;
        if (!account || orderId == null || !offsaleTarget) return;
        if (session.isCurrent(offsaleTarget.sessionToken)) await reloadListed(orderId);
        await props.onCreated(account, orderId);
      }}
    />
  </>);
}
