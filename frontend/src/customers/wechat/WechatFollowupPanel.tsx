import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { ErrorBanner, HelpHint, Select, PermissionButton, DataTable } from "@/shared/ui";
import { Alert, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import type { CustomerOption } from "../../shared/api/customers.api";
import type { OptionItem } from "../../shared/api/types/common";
import { wechatApi, type WechatFollowup, type WechatFollowupPage } from "../../shared/api/wechat.api";
import { appConfirm } from "@/shared/ui/appFeedback";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "../../shared/lib/format";

const KEEP = "__KEEP__";
const CLEAR = "__CLEAR__";

export function WechatFollowupPanel({ conversationId, canManage, canReadCustomers, associationPending = false, customerIds, customers, statuses, statusesError, onReloadStatuses, onDirtyChange, onPendingChange, onSaved, initialCustomerId }: {
  onDirtyChange: (dirty: boolean) => void;
  associationPending?: boolean;
  conversationId: number; canManage: boolean; canReadCustomers: boolean; customerIds: number[]; initialCustomerId?: number;
  customers: CustomerOption[]; statuses: OptionItem[] | null; statusesError: string; onReloadStatuses: () => void; onPendingChange: (pending: boolean) => void; onSaved: () => void;
}) {
  const mobile = useH5Viewport();
  const fieldId = useId();
  const [customerId, setCustomerId] = useState<number | null>(() => canReadCustomers ? initialCustomerId ?? null : null);
  // 从档案回看已解除关联的历史，不自动改为给整个会话写跟进。
  const historical = customerId !== null && !customerIds.includes(customerId);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [history, setHistory] = useState<WechatFollowupPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState(KEEP);
  const session = useRequestSession(`${conversationId}:${customerId ?? "conversation"}`);
  const request = useRecoverableQuery(true);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  // undefined 表示新草稿，null 表示首次提交时没有历史记录。
  const [retryLatest, setRetryLatest] = useState<number | null | undefined>();
  const resetDraft = () => { draft.reset(); setRetryLatest(undefined); };
  const readOnly = historical || history?.customer_disabled || action.error?.code === "CUSTOMER_DISABLED";
  const targetOptions = useMemo(() => {
    if (!canReadCustomers || (!customerIds.length && !historical)) return [];
    const byId = new Map<number, CustomerOption>();
    for (const customer of customers) {
      if (!byId.has(customer.id)) byId.set(customer.id, customer);
    }
    return [
      { value: "conversation", label: "会话整体 / 待关联" },
      ...(historical ? [{ value: customerId, label: "原客户（历史跟进）", disabled: true }] : []),
      ...customerIds.map((id) => {
        const customer = byId.get(id);
        return { value: id, label: customer ? `${customer.customer_no} ${customer.display_name}` : `客户 #${id}` };
      }),
    ];
  }, [canReadCustomers, customerId, customerIds, customers, historical]);

  useEffect(() => {
    if (!canReadCustomers) setCustomerId(null);
  }, [canReadCustomers]);
  const load = useCallback(async (targetPage: number) => {
    const token = session.current(); const requestToken = request.start();
    setLoading(true); setError("");
    try {
      const result = await wechatApi.followups(conversationId, { limit: pageSize, offset: (targetPage - 1) * pageSize, ...(customerId === null ? {} : { customer_id: customerId }) });
      if (session.isCurrent(token) && request.isCurrent(requestToken)) setHistory(result);
    } catch (err) {
      if (session.isCurrent(token) && request.isCurrent(requestToken)) {
        request.onFailure(requestToken, err, () => void load(targetPage));
        setHistory(null);
        setError(normalizeError(err).message);
      }
    } finally {
      if (session.isCurrent(token) && request.isCurrent(requestToken)) setLoading(false);
    }
  }, [conversationId, customerId, pageSize, request, session]);
  useEffect(() => {
    setHistory(null); setNote(""); setStatus(KEEP); action.clearError(); resetDraft();
  }, [conversationId, customerId, action.clearError]);
  useEffect(() => {
    setPage(1);
    void load(1);
  }, [load]);

  const updateScope = async (value: string | number) => {
    const next = value === "conversation" ? null : Number(value);
    if (next === customerId || action.isPending() || associationPending) return;
    if (dirty) {
      const token = session.current();
      const discard = await appConfirm({
        title: "放弃未保存的跟进？", content: "切换跟进对象后，当前填写的内容和状态将丢失。",
        okText: "放弃并切换", cancelText: "继续编辑", okButtonProps: { danger: true }, autoFocusButton: "cancel",
      });
      if (!discard || !session.isCurrent(token) || action.isPending()) return;
    }
    setCustomerId(next);
  };
  const unavailableStatus = status !== KEEP && status !== CLEAR
    && !statuses?.some((item) => item.value === status && !item.disabled);
  const save = async () => {
    if (!history || loading || readOnly || associationPending || unavailableStatus || !canManage || action.isPending()) return;
    const trimmed = note.trim();
    const changeStatus = status !== KEEP;
    const nextStatus = status === CLEAR ? null : status;
    if (retryLatest === undefined && !trimmed && (!changeStatus || nextStatus === history.current_status_code)) return;
    const token = session.current();
    onPendingChange(true);
    try {
      await action.run(async () => {
        const expected = retryLatest === undefined ? history.latest_id : retryLatest;
        try {
          await wechatApi.createFollowup(conversationId, {
            customer_id: customerId, expected_latest_id: expected, change_status: changeStatus,
            ...(changeStatus ? { status_code: nextStatus } : {}), ...(trimmed ? { note: trimmed } : {}),
          }, draft.get(expected ?? 0).key);
        } catch (err) {
          if (!session.isCurrent(token)) return;
          // 回执丢失后，即使刷新到了新记录，也须原样重放；明确拒绝则允许核对后更新版本。
          const { code } = normalizeError(err);
          setRetryLatest(!code || code === "WRITE_RESULT_UNKNOWN" ? expected : undefined);
          throw err;
        }
        if (!session.isCurrent(token)) return;
        resetDraft(); setNote(""); setStatus(KEEP); setPage(1);
        await load(1);
        if (session.isCurrent(token)) onSaved();
      });
    } finally { onPendingChange(false); }
  };
  const currentStatus = history?.current_status_label ?? history?.current_status_code ?? "未设置";
  const changed = status !== KEEP && (status === CLEAR ? null : status) !== (history?.current_status_code ?? null);
  const dirty = !readOnly && (retryLatest !== undefined || changed || note.trim().length > 0);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  return <section aria-label="人工跟进" className={mobile ? "ui-stack" : "ui-stack wechat-followup"}>
    <Space><HelpHint label="人工跟进" text={<Typography.Text strong>人工跟进</Typography.Text>}>人工记录与 AI 建议分开保存；群内各客户单独跟进。</HelpHint></Space>
    {!mobile && <label htmlFor={targetOptions.length ? fieldId + "-target" : undefined}>跟进对象</label>}
    {targetOptions.length > 0 ? <Select id={fieldId + "-target"} aria-label="跟进对象" value={customerId ?? "conversation"} disabled={action.pending || associationPending} onChange={value => void updateScope(value)} options={targetOptions} /> : <Typography.Text>会话整体 / 待关联</Typography.Text>}
    {!canReadCustomers && customerIds.length > 0 && <Typography.Text type="secondary">客户跟进需要客户查看权限。</Typography.Text>}
    {statusesError && <ErrorBanner error={{ message: `跟进状态加载失败：${statusesError}` }} retryPermission="wechat.read" retryText="重新加载状态" onRetry={onReloadStatuses} />}
    {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" retryText="重新加载跟进记录" onRetry={() => void load(page)} />}
    {action.error && <ErrorBanner error={{ message: action.error.message }} retryPermission="wechat.read" retryText="刷新记录" onRetry={() => void load(page)} />}
    <Typography.Text>当前人工状态：{history ? currentStatus : error ? "暂不可用" : "加载中"}</Typography.Text>
    {historical && <Alert type="info" showIcon message="该客户已解除关联，历史跟进只读。切换跟进对象后可记录其他跟进。" />}
    {!historical && readOnly && <Alert type="info" showIcon message="该客户已拉黑或合并，历史跟进只读。切换跟进对象后可记录其他跟进。" />}
    {canManage && !readOnly && <div className="ui-stack wechat-followup__editor">
      {!mobile && <label htmlFor={fieldId + "-status"}>更改状态</label>}
      <Select id={fieldId + "-status"} aria-label="更改跟进状态" value={status} disabled={!history || !statuses || loading || associationPending || action.pending} onChange={(value) => { resetDraft(); setStatus(String(value)); }} options={[
        { value: KEEP, label: "保持当前状态" }, { value: CLEAR, label: "清空状态" },
        ...(statuses ?? []).filter((item) => !item.disabled).map((item) => ({ value: item.value, label: item.label })),
      ]} />
      {unavailableStatus && statuses && <Alert type="warning" showIcon message="所选跟进状态已不可用，请重新选择" />}
      {!mobile && <label htmlFor={fieldId + "-note"}>跟进内容</label>}
      <Input.TextArea id={fieldId + "-note"} aria-label="跟进内容" value={note} maxLength={2000} disabled={!history || loading || associationPending || action.pending} onChange={(event) => { resetDraft(); setNote(event.target.value); }} placeholder="记录沟通结果或下一步" />
      <PermissionButton permission="wechat.followup" type="primary" loading={action.pending} disabled={!history || loading || associationPending || unavailableStatus || !dirty} onClick={() => void save()}>添加跟进</PermissionButton>
    </div>}
    <DataTable<WechatFollowup> rowKey="id" rows={history?.items ?? []} loading={loading} page={page} pageSize={pageSize} total={history?.total ?? 0}
      onPageChange={(value, size) => {
        if (action.isPending()) return;
        if (size !== pageSize) { setPageSize(size); return; }
        setPage(value);
        void load(value);
      }} controlledPaging h5Summary={["created_at", "status", "note", "customer"]} columns={[
        { title: "时间", dataIndex: "created_at", render: (value: string) => formatDateTimeMinute(value) },
        { title: "操作人", dataIndex: "created_by" },
        { title: "跟进状态", key: "status", render: (_, item) => item.status_label ?? item.status_code ?? "未设置" },
        { title: "跟进内容", dataIndex: "note", render: (value: string | null) => value || "—" },
        { title: "历史归属", key: "customer", render: (_, item) => item.customer_id !== null && item.customer_id !== customerId ? `${item.source_customer_no || `客户 #${item.customer_id}`}（历史关联）` : "—" },
      ]} />
  </section>;
}
