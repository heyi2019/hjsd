import { appMessage } from "../../../shared/ui/appFeedback";
import { configurableLabel } from "../../../shared/lib/optionSets";
import { Form, Radio, Spin } from "antd";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { employeesApi } from "../../../shared/api/org.api";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { rebatesApi } from "../../../shared/api/rebates.api";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { Rebate } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { normalizeError } from "../../../shared/api/client";
import { today } from "../../../shared/lib/format";
import { formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { moneyRules } from "../../../shared/lib/validators";
import { BusinessActionModal, BusinessRegistrationForm, ErrorBanner, MoneyInput, PermissionButton } from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import "./RebateModal.css";
import { RebateDetails } from "./RebateDetails";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";

type RebateKind = "BUY" | "SELL";

const REBATE_KIND_LABEL: Record<RebateKind, string> = {
  BUY: "买号返点（对应回收/提号）",
  SELL: "卖号返点（对应售出）",
};

function sourceOrder(detail: AccountExecutionDetail | null, sourceOrderId: number | null | undefined, kind: RebateKind) {
  const order = detail?.orders.find((item) => item.order_id === sourceOrderId);
  if (!order) return undefined;
  if (kind === "BUY") return ["HS", "TH"].includes(order.order_type) ? order : undefined;
  return order;
}

export function InventoryRebateModal(props: {
  account: Account | null;
  onClose: () => void;
  onCreated: (account: Account) => void | Promise<void>;
}) {
  const [detail, setDetail] = useState<AccountExecutionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const createWrite = useKeyedAsyncAction("rebate-create", `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`);
  const editWrite = useKeyedAsyncAction("rebate-edit", `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`);
  const deleteWrite = useKeyedAsyncAction("rebate-delete", `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`);
  const submitting = createWrite.pending;
  const editSubmitting = editWrite.pending;
  const [editError, setEditError] = useState<{ message: string; code?: string } | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [rebates, setRebates] = useState<Rebate[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [editTarget, setEditTarget] = useState<Rebate | null>(null);
  const currentEditTarget = useRef(editTarget);
  currentEditTarget.current = editTarget;
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const detailsRequest = useLatestRequest();
  const employeesRequest = useLatestRequest();
  const session = useRequestSession(props.account);
  const idempotency = useIdempotencyDraft();
  const open = Boolean(props.account);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(open ? "INVREBATE" : undefined);
  const { labels } = useOrderFormSectionLabels(open ? "INVREBATE" : undefined);

  useEffect(() => {
    if (!open || !props.account) return;
    const sourceOrderId = props.account.source_order_id;
    setLoading(false);
    setError(null);
    setDetail(null);
    setRebates([]);
    setEditTarget(null);
    setEditError(null);
    form.resetFields();
    editForm.resetFields();
    if (sourceOrderId == null) {
      setError({ message: "当前账号没有绑定来源订单，无法登记返点" });
      return;
    }
    const request = detailsRequest.start();
    setLoading(true);
    void ordersApi.executionDetail(sourceOrderId)
      .then(async (value) => {
        if (!detailsRequest.isCurrent(request)) return;
        const items = await rebatesApi.list({ source_order_id: sourceOrderId });
        if (!detailsRequest.isCurrent(request)) return;
        setDetail(value);
        setRebates(items);
        const firstKind: RebateKind | undefined = sourceOrder(value, sourceOrderId, "BUY") ? "BUY" : sourceOrder(value, sourceOrderId, "SELL") ? "SELL" : undefined;
        form.setFieldsValue({
          rebate_type: firstKind,
          amount: undefined,
        });
      })
      .catch((cause) => {
        if (detailsRequest.isCurrent(request)) setError(normalizeError(cause));
      })
      .finally(() => {
        if (detailsRequest.isCurrent(request)) setLoading(false);
      });
    return () => {
      detailsRequest.invalidate();
    };
  }, [detailsRequest, editForm, form, open, props.account]);

  useEffect(() => {
    if (!open) return;
    const request = employeesRequest.start();
    void employeesApi.list()
      .then((items) => { if (employeesRequest.isCurrent(request)) setEmployees(items); })
      .catch((cause) => { if (employeesRequest.isCurrent(request)) setError(normalizeError(cause)); });
    return employeesRequest.invalidate;
  }, [employeesRequest, open]);

  const availableKinds = useMemo(
    () => (["BUY", "SELL"] as RebateKind[]).filter((kind) => sourceOrder(detail, props.account?.source_order_id, kind)),
    [detail, props.account?.source_order_id],
  );
  const rebateOptions = (config.rebate_type?.options?.length
    ? config.rebate_type.options.filter((option) => option.value === "BUY" || option.value === "SELL")
    : (["BUY", "SELL"] as RebateKind[]).map((kind) => ({
      value: kind, label: configurableLabel("REBATE_TYPE", kind, REBATE_KIND_LABEL),
    })))
    .map((option) => ({ ...option, disabled: !availableKinds.includes(option.value as RebateKind) }));
  useEffect(() => {
    if (!open || loading || !configReady) return;
    const enabled = rebateOptions.filter((option) => !option.disabled);
    const selected = form.getFieldValue("rebate_type") as string | undefined;
    if (!enabled.some((option) => option.value === selected)) {
      const next = enabled[0]?.value;
      if (selected !== next) form.setFieldValue("rebate_type", next);
    }
  }, [open, loading, configReady, form, rebateOptions]);

  const submit = async (values: { rebate_type?: RebateKind; amount?: string; collected_on?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) => {
    const account = props.account;
    if (!account || !configReady) return;
    const kind = values.rebate_type;
    const order = kind ? sourceOrder(detail, account.source_order_id, kind) : undefined;
    if (!kind || !order) return;
    const submittedSession = session.current();
    await createWrite.run(async () => {
      try {
        await rebatesApi.create({
          source_order_id: order.order_id,
          rebate_type: kind,
          amount: values.amount!,
          collected_on: values.collected_on ?? today(),
          channel: kind === "BUY" ? "买号返点" : "卖号返点",
          note: REBATE_KIND_LABEL[kind],
          operator_user_ids: values.operator_user_ids,
          form_extra: formExtraOrUndefined(values.form_extra),
        }, idempotency.get(submittedSession).key);
        appMessage.success("返点已登记");
        if (session.isCurrent(submittedSession)) {
          form.resetFields();
          close();
        }
        void Promise.resolve().then(() => props.onCreated(account))
          .catch(() => appMessage.warning("返点已登记，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) setError(error);
        else appMessage.error(`${account.source_order_no ?? `账号 ${account.id}`}：${error.message}`);
      }
    });
  };

  const submitEdit = async () => {
    const account = props.account;
    const target = editTarget;
    if (!target || !account || !configReady || editSubmitting) return;
    const submittedSession = session.current();
    let values: { amount?: string; collected_at?: string; operator_user_ids?: number[] };
    try {
      values = await editForm.validateFields();
    } catch {
      return;
    }
    if (!session.isCurrent(submittedSession) || currentEditTarget.current !== target) return;
    await editWrite.run(async () => {
      setEditError(null);
      try {
        const updated = await rebatesApi.update(target.id, {
          amount: values.amount,
          collected_at: values.collected_at,
          operator_user_ids: values.operator_user_ids,
        });
        if (session.isCurrent(submittedSession)) {
          setRebates((current) => current.map((item) => item.id === updated.id ? updated : item));
          setEditTarget(null);
          editForm.resetFields();
        }
        appMessage.success("返点明细已更新");
        // 返点是收入"其中项"，编辑会改变订单利润/分润：必须通知上层刷新订单详情与统计（与登记/删除同口径）。
        void Promise.resolve().then(() => props.onCreated(account))
          .catch(() => appMessage.warning("返点已更新，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) setEditError(error);
        else appMessage.error(`${account.source_order_no ?? `账号 ${account.id}`}：${error.message}`);
      }
    });
  };

  const removeRebate = async (target: Rebate) => {
    const account = props.account;
    if (!account) return;
    const submittedSession = session.current();
    await deleteWrite.run(async () => {
      setEditError(null);
      try {
        await rebatesApi.remove(target.id);
        if (session.isCurrent(submittedSession)) {
          setRebates((current) => current.filter((item) => item.id !== target.id));
          if (editTarget?.id === target.id) setEditTarget(null);
        }
        appMessage.success("误登记返点已撤销");
        void Promise.resolve().then(() => props.onCreated(account))
          .catch(() => appMessage.warning("返点已撤销，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) setEditError(error);
        else appMessage.error(`${account.source_order_no ?? `账号 ${account.id}`}：${error.message}`);
      }
    });
  };

  const close = () => {
    session.invalidate();
    detailsRequest.invalidate();
    setEditTarget(null);
    props.onClose();
  };

  const startEdit = (row: Rebate) => {
    setEditError(null);
    editForm.setFieldsValue({
      amount: row.amount,
      collected_at: row.collected_at,
      operator_user_ids: row.operator_user_ids ?? undefined,
    });
    setEditTarget(row);
  };

  return (
    <>
    <BusinessActionModal
      title="登记返点"
      fieldCount={3 + Object.keys(config).length}
      open={open}
      destroyOnHidden
      wrapClassName="inventory-rebate-modal"
      onCancel={close}
      width={900}
      footer={
        <PermissionButton permission="order.event.post" type="primary" aria-label="确认登记" loading={submitting} disabled={!configReady} onClick={() => form.submit()}>
          确认登记
        </PermissionButton>
      }
    >
      <ErrorBanner error={error} />
      <InventoryAccountSummary account={props.account} />
      {loading ? <Spin size="small" /> : (
        <FieldConfigContext.Provider value={config}>
          <BusinessRegistrationForm
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }}
            scope="INVREBATE"
            name={`rebate-create-${formId}`}
            form={form}
            className="inventory-rebate-form ui-form-spaced"
            onFinish={submit}
          >
            <FieldConfigStatus scope="INVREBATE" ready={configReady} error={configError} retry={retryConfig} />
            <CfgItem
              name="rebate_type"
              label="返点类型"
              rules={[{ required: true, message: "请选择一种返点类型" }]}
            >
              <Radio.Group
                options={rebateOptions}
                onChange={(event) => {
                  const kind = event.target.value as RebateKind;
                  form.setFieldsValue({ rebate_type: kind });
                }}
              />
            </CfgItem>
            {!availableKinds.length ? <p className="muted">当前账号没有可关联的业务订单</p> : null}
            <div className="rebate-core-fields">
              <CfgItem
                name="amount"
                label="返点金额"
                rules={[{ required: true, message: "请输入返点金额" }, ...moneyRules("返点金额")]}
              >
                <MoneyInput placeholder="请输入返点金额" />
              </CfgItem>
              <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
            </div>
            <SectionLabelsContext.Provider value={labels}><CustomFieldSections testIdSuffix="inventory-rebate" /></SectionLabelsContext.Provider>
          </BusinessRegistrationForm>
        </FieldConfigContext.Provider>
      )}
      {!loading ? (
        <RebateDetails
          rebates={rebates} employees={employees} editTarget={editTarget} editForm={editForm}
          editError={editError} editSubmitting={editSubmitting} deleting={deleteWrite.pending}
          configReady={configReady} formId={formId} onSave={submitEdit} onRemove={removeRebate}
          onStartEdit={startEdit} onCancelEdit={() => { setEditTarget(null); setEditError(null); }}
        />
      ) : null}
    </BusinessActionModal>
    </>
  );
}
