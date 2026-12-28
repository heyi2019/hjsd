import { Form } from "antd";
import dayjs from "dayjs";
import { useEffect, useId, useRef, useState } from "react";
import { useSession } from "../../../shared/state/session";
import { appMessage } from "../../../shared/ui/appFeedback";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { employeesApi } from "../../../shared/api/org.api";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { rebatesApi } from "../../../shared/api/rebates.api";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { Rebate } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { normalizeError } from "../../../shared/api/client";
import { countCustomFields, formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { proofImagesPayload } from "../../../shared/lib/proofImages";
import { useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import type { RebateKind, RebateValues } from "./RebateRegistrationForm";

const REBATE_KIND_LABEL: Record<RebateKind, string> = {
  BUY: "买号返点（对应回收/提号）",
  SELL: "卖号返点（对应售出）",
};

type SourceOrder = Pick<AccountExecutionDetail["orders"][number], "order_id" | "status" | "order_type">;

function rebateKinds(order: SourceOrder | undefined): RebateKind[] {
  if (!order || !["ACTIVE", "INSTALLMENT", "COMPLETED"].includes(order.status)) return [];
  return ["HS", "TH"].includes(order.order_type) ? ["BUY", "SELL"] : ["SELL"];
}

export type InventoryRebateProps = {
  account: Account | null;
  onClose: () => void;
  onCreated: (account: Account) => void | Promise<void>;
};


export function useInventoryRebate(props: InventoryRebateProps) {
  const readRebates = useSession().can("rebate.read");
  const [loadedOrder, setLoadedOrder] = useState<SourceOrder>();
  // 按需挂载时先等待明细，避免首帧出现随后会被重置的输入框。
  const [loading, setLoading] = useState(props.account?.source_order_id != null);
  const [detailsError, setDetailsError] = useState<{ message: string; code?: string } | null>(null);
  const [detailsAttempt, setDetailsAttempt] = useState(0);
  const accountKey = `${props.account?.id ?? "closed"}:${props.account?.source_order_id ?? "none"}`;
  const sourceOrderId = props.account?.source_order_id;
  const createWrite = useKeyedAsyncAction("rebate-create", accountKey);
  const editWrite = useKeyedAsyncAction("rebate-edit", accountKey);
  const submitting = createWrite.pending;
  const editSubmitting = editWrite.pending;
  const [editError, setEditError] = useState<{ message: string; code?: string } | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [rebates, setRebates] = useState<Rebate[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [employeesError, setEmployeesError] = useState<{ message: string; code?: string } | null>(null);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [employeesAttempt, setEmployeesAttempt] = useState(0);
  const [editTarget, setEditTarget] = useState<Rebate | null>(null);
  const currentEditTarget = useRef(editTarget);
  currentEditTarget.current = editTarget;
  const [form] = Form.useForm<RebateValues>();
  const [editForm] = Form.useForm();
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const detailsRequest = useLatestRequest();
  const employeesRequest = useLatestRequest();
  const session = useRequestSession(accountKey);
  const idempotency = useIdempotencyDraft();
  const open = Boolean(props.account);
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(open ? "INVREBATE" : undefined);
  const customFieldCount = countCustomFields(config);
  const { labels } = useOrderFormSectionLabels(open ? "INVREBATE" : undefined);

  useEffect(() => {
    if (!open) return;
    setLoading(false);
    setError(null);
    setDetailsError(null);
    setLoadedOrder(undefined);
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
    void Promise.all([
      ordersApi.executionDetail(sourceOrderId, { action: "rebate" }),
      readRebates ? rebatesApi.list({ source_order_id: sourceOrderId }) : [],
    ])
      .then(([value, items]) => {
        if (!detailsRequest.isCurrent(request)) return;
        const source = value.orders.find((item) => item.order_id === sourceOrderId);
        setLoadedOrder(source);
        setRebates(items);
        form.setFieldsValue({
          rebate_type: rebateKinds(source)[0],
          amount: undefined,
        });
      })
      .catch((cause) => {
        if (detailsRequest.isCurrent(request)) setDetailsError(normalizeError(cause));
      })
      .finally(() => {
        if (detailsRequest.isCurrent(request)) setLoading(false);
      });
    return () => {
      detailsRequest.invalidate();
    };
  }, [accountKey, detailsAttempt, detailsRequest, editForm, form, open, readRebates, sourceOrderId]);

  useEffect(() => {
    if (!open) return;
    const request = employeesRequest.start();
    const token = session.current();
    setEmployees([]);
    setEmployeesError(null);
    setEmployeesLoading(true);
    void employeesApi.list(employeesAttempt ? { fresh: true } : undefined)
      .then((items) => {
        if (!Array.isArray(items)) throw new Error("员工列表数据不可用");
        if (session.isCurrent(token) && employeesRequest.isCurrent(request)) setEmployees(items);
      })
      .catch((cause) => { if (session.isCurrent(token) && employeesRequest.isCurrent(request)) setEmployeesError(normalizeError(cause)); })
      .finally(() => { if (session.isCurrent(token) && employeesRequest.isCurrent(request)) setEmployeesLoading(false); });
    return employeesRequest.invalidate;
  }, [accountKey, employeesAttempt, employeesRequest, open, session]);

  const order = loadedOrder?.order_id === sourceOrderId ? loadedOrder : undefined;
  const availableKinds = rebateKinds(order);
  const unavailableMessage = order?.status === "CANCELLED"
    ? "已取消订单不可新增返点，已有返点仍可编辑。"
    : "当前账号没有可关联的业务订单";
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

  const submit = async (values: RebateValues) => {
    const account = props.account;
    if (!account || !configReady) return;
    const kind = values.rebate_type;
    if (!kind || !order || !availableKinds.includes(kind)) return;
    const submittedSession = session.current();
    await createWrite.run(async () => {
      setError(null);
      try {
        const draft = idempotency.get(submittedSession);
        await rebatesApi.create({
          source_order_id: order.order_id,
          rebate_type: kind,
          pool_id: values.pool_id,
          amount: values.amount!,
          collected_on: values.collected_on ?? dayjs(draft.startedAt).format("YYYY-MM-DD"),
          channel: kind === "BUY" ? "买号返点" : "卖号返点",
          note: REBATE_KIND_LABEL[kind],
          operator_user_ids: values.operator_user_ids,
          form_extra: formExtraOrUndefined(values.form_extra),
          ...proofImagesPayload(values as unknown as Record<string, unknown>),
        }, draft.key);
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
          expected_revision: target.revision,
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

  return {
    open, config, configReady, configError, retryConfig, customFieldCount, labels,
    loading, error, detailsError, retryDetails: () => setDetailsAttempt((attempt) => attempt + 1),
    employeesError, employeesLoading, retryEmployees: () => setEmployeesAttempt((attempt) => attempt + 1),
    form, editForm, formId, rebateOptions, availableKinds, unavailableMessage, employees,
    readRebates,
    showTotals: readRebates && Boolean(order) && !loading && !detailsError,
    rebates, editTarget, editError, editSubmitting, submitting,
    submit, submitEdit, close, startEdit, setEditTarget, setEditError,
  };
}
