import { DetailLoading } from "@/shared/ui/PageLoading";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { CashflowProofField } from "./CashflowProofField";
import { CashflowProof } from "@/finance/shared/ProofGallery";
import { H5FormCardsContext, RegistrationHistory, RegistrationHistoryTitle } from "@/shared/ui/modals/BusinessRegistrationForm";
import { Form, Input, Popover, Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { normalizeError } from "../../shared/api/client";
import { orderCashflowsApi, type OrderCashflowDetail, type OrderCashflowDetails, type OrderCashflowSnapshot } from "../../shared/api/orderCashflows.api";
import type { EmployeeOption } from "../../shared/api/types/org";
import { EmployeeSelectControl } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useKeyedAsyncAction } from "../../shared/hooks/useKeyedAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import { isMoneyString } from "../../shared/lib/money";
import { poolsApi } from "../../shared/api/pools.api";
import type { Pool } from "../../shared/api/types/finance";
import { poolOptions } from "../shared/poolOptions";
import { useReferenceList } from "../../shared/hooks/useReferenceList";
import { Select, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, StatusTag, dateValueProps } from "../../shared/ui";
import { AmountCountSummary } from "@/finance/shared/AmountCountSummary";
import { DetailSectionHeading } from "@/shared/ui/details/DetailSectionHeading";
import { appMessage } from "../../shared/ui/appFeedback";
import { useSession } from "../../shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import "./cashflow-details.css";

const STALE_SUMMARY_ERRORS = new Set(["ORDER_STATUS_CONFLICT", "RESOURCE_NOT_FOUND", "WRITE_RESULT_UNKNOWN"]);

function snapshot(row: OrderCashflowDetail): OrderCashflowSnapshot {
  return { amount: row.amount, created_at: row.created_at, operator_user_ids: row.operator_user_ids, note: row.note, pool_id: row.pool_id, direction: row.direction };
}

function hasValidAmountAndDirection(item: OrderCashflowDetail | null | undefined): item is OrderCashflowDetail {
  return Boolean(item && isMoneyString(item.amount) && !item.amount.startsWith("-")
    && (item.direction === "IN" || item.direction === "OUT"));
}

function isCompleteDetail(item: OrderCashflowDetail | null | undefined): item is OrderCashflowDetail {
  return hasValidAmountAndDirection(item) && Number.isSafeInteger(item.id) && item.id > 0 && typeof item.flow_no === "string"
    && ["MANUAL", "REBATE", "OTHER"].includes(item.kind) && typeof item.note === "string"
    && typeof item.created_at === "string" && dayjs(item.created_at).isValid()
    && Array.isArray(item.operator_user_ids) && typeof item.operator === "string"
    && (item.rebate_id === null || Number.isSafeInteger(item.rebate_id));
}

function isCompleteSummary(summary: OrderCashflowDetails["summary"] | undefined) {
  return summary && [summary.count_in, summary.count_out].every(count => Number.isSafeInteger(count) && count >= 0)
    && [summary.total_in, summary.total_out].every(amount => isMoneyString(amount) && !amount.startsWith("-"));
}

export function CashflowPoolSelect({ row, pools, value, onChange, ...control }: {
  row: OrderCashflowDetail; pools: Pool[]; value?: number; onChange?: (id: number) => void;
}) {
  const options = poolOptions(pools).filter(option => !option.disabled);
  if (row.pool_id != null && !options.some(option => option.value === row.pool_id)) {
    options.unshift({ value: row.pool_id, label: row.pool_name || "原资金账户", disabled: true });
  }
  return <Select {...control} aria-label={`编辑资金账户 ${row.flow_no}`} value={value} onChange={onChange}
    options={options} placeholder="选择资金账户" notFoundContent="暂无可用资金账户" />;
}

type CashflowEditCells = Partial<Record<"pool" | "amount" | "created_at" | "operator" | "note", ReactNode>>;

// 仅直达订单编辑时提供本次打开的在途请求。普通详情、手工收支及后续刷新始终重新读取。
export const InitialOrderCashflows = createContext<((orderId: number) => Promise<OrderCashflowDetails> | undefined) | null>(null);

type CashflowDetailsProps = {
  orderId: number; users: EmployeeOption[]; onChanged: () => void | Promise<void>;
  scope: "all" | "manual";
  onBusyChange?: (busy: boolean) => void; refreshKey?: unknown; showTitle?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  editDisabled?: boolean;
  h5DetailTable?: boolean;
  /** 详情页由外层统一切换查看和编辑，独立弹窗仍逐行保存。 */
  orderEditor?: "view" | ((row: OrderCashflowDetail) => CashflowEditCells | undefined);
};

export function CashflowDetails(props: CashflowDetailsProps) {
  // 切换订单或明细范围时同时隔离表单和表格的上一次加载结果。
  return <OrderCashflowTable key={`${props.orderId}:${props.scope}`} {...props} />;
}

function OrderCashflowTable({ orderId, users, onChanged, onBusyChange, onDirtyChange, editDisabled, refreshKey, scope, showTitle = true, h5DetailTable = false, orderEditor }: CashflowDetailsProps) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const cards = useContext(H5FormCardsContext);
  const showDetailTable = h5DetailTable && mobile;
  const desktopEntry = !mobile && scope === "manual";
  const noteLast = desktopEntry || showDetailTable;
  const showYuan = desktopEntry || showDetailTable || cards;
  const canRead = can("finance.detail.read");
  const takeInitial = useContext(InitialOrderCashflows);
  const [details, setDetails] = useState<OrderCashflowDetails | null>(null);
  const [summaryStale, setSummaryStale] = useState(false);
  const rows = details?.items ?? [];
  const [target, setTarget] = useState<OrderCashflowDetail | null>(null);
  const { items: pools, error: poolError, loading: poolsLoading, reload: reloadPools } = useReferenceList("pools", poolsApi.list, target?.pool_id != null);
  const poolUnavailable = target?.pool_id != null && (poolsLoading || Boolean(poolError));
  const currentTarget = useRef(target);
  currentTarget.current = target;
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [form] = Form.useForm();
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const request = useLatestRequest();
  const write = useKeyedAsyncAction("cashflow-details", String(orderId));
  const [revision, setRevision] = useState(0);
  const refresh = useRef({ key: refreshKey, pending: false });
  useEffect(() => {
    // 同单在另一个弹窗中仍在保存时，当前读到的明细可能早于写入提交。
    if (!Object.is(refresh.current.key, refreshKey) || (write.pending && !target)) {
      refresh.current = { key: refreshKey, pending: true };
    }
    if (refresh.current.pending && !target && !write.pending) {
      refresh.current.pending = false;
      setRevision((value) => value + 1);
    }
  }, [refreshKey, target, write.pending]);
  useEffect(() => { onBusyChange?.(write.pending); }, [onBusyChange, write.pending]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  // 取消、保存成功或切换订单时只清理明细草稿，保留上方登记表的修改。
  useEffect(() => () => onDirtyChange?.(false), [target, onDirtyChange]);

  useEffect(() => {
    const token = request.start();
    if (!canRead) { setLoading(false); setDetails(null); return request.invalidate; }
    setLoading(true);
    setError(null);
    setDetails(null);
    setSummaryStale(false);
    setTarget(null);
    const initial = scope === "all" && !revision ? takeInitial?.(orderId) : undefined;
    void (initial ?? orderCashflowsApi.listDetails(orderId, scope)).then((result) => {
      if (!Array.isArray(result?.items) || !result.items.every(isCompleteDetail) || !isCompleteSummary(result.summary)) {
        throw new Error("资金明细数据不可用");
      }
      if (request.isCurrent(token)) setDetails(result);
    }).catch((cause) => {
      if (request.isCurrent(token)) setError(normalizeError(cause));
    }).finally(() => {
      if (request.isCurrent(token)) setLoading(false);
    });
    return request.invalidate;
  }, [canRead, orderId, request, revision, scope, takeInitial]);

  const refreshParent = (token: number, flowNo: string) => {
    void Promise.resolve().then(onChanged).catch(() => appMessage.warning(
      `${request.isCurrent(token) ? "" : `${flowNo} `}资金明细已更新，但订单刷新失败，请手动刷新`,
    ));
  };
  const save = async () => {
    if (!target || write.pending || editDisabled || poolUnavailable) return;
    const token = request.current();
    let values: { pool_id?: number; amount: string; created_at: string; operator_user_ids?: number[]; note?: string };
    try { values = await form.validateFields(); } catch { return; }
    if (!request.isCurrent(token) || currentTarget.current !== target) return;
    await write.run(async () => {
      try {
        setError(null);
        const updated = await orderCashflowsApi.updateDetail(orderId, target.id, {
          ...(values.pool_id != null && values.pool_id !== target.pool_id ? { pool_id: values.pool_id } : {}),
          amount: values.amount, created_at: values.created_at, operator_user_ids: values.operator_user_ids ?? [],
          ...(target.kind === "MANUAL" ? { note: values.note } : {}), expected: snapshot(target),
        });
        const valid = isCompleteDetail(updated) && updated.id === target.id;
        if (request.isCurrent(token)) {
          setTarget(null);
          setDetails(null);
          if (valid) {
            // 与外部刷新合并，写入结束后统一读取最新明细及同一范围的汇总。
            refresh.current.pending = true;
            setLoading(true);
          } else {
            setError({ message: "资金明细已更新，但返回数据异常，请重新加载" });
          }
        }
        appMessage.success(`${request.isCurrent(token) ? "" : `${target.flow_no} `}资金明细已更新`);
        if (!valid && !request.isCurrent(token)) appMessage.warning(`${target.flow_no} 资金明细返回数据异常，请重新加载`);
        refreshParent(token, target.flow_no);
      } catch (cause) {
        const failure = normalizeError(cause);
        if (request.isCurrent(token)) {
          setError(failure);
          if (failure.code && STALE_SUMMARY_ERRORS.has(failure.code)) setSummaryStale(true);
        } else appMessage.error(`${target.flow_no}：${failure.message}`);
      }
    });
  };
  const canEdit = can("order.event.post");
  const editCells = new Map<number, CashflowEditCells>();
  if (typeof orderEditor === "function") {
    for (const row of rows) {
      if (!canEdit && !row.amount_only) continue;
      const cells = orderEditor(row);
      if (cells) editCells.set(row.id, cells);
    }
  }
  const noteColumn: ColumnsType<OrderCashflowDetail>[number] = {
    title: "收支备注", dataIndex: "note", width: desktopEntry ? 185 : 115, className: "ui-table-note", render: (value: string, row) => target?.id === row.id && row.kind === "MANUAL"
      ? <Form.Item name="note" rules={[{ required: true, whitespace: true, message: "请输入收支备注" }]}><Input aria-label="编辑收支备注" /></Form.Item> : editCells.get(row.id)?.note ?? (value || "-"),
  };
  const columns: ColumnsType<OrderCashflowDetail> = [
    ...(!noteLast ? [noteColumn] : []),
    { title: "收支", dataIndex: "direction", width: desktopEntry ? 100 : 54, className: "order-cashflow-direction",
      onCell: showDetailTable ? (row) => ({ className: row.direction === "IN" ? "order-cashflow-income" : "order-cashflow-expense" }) : undefined,
      render: (value: string) => {
        const income = value === "IN";
        const label = income ? "收入" : "支出";
        if (showDetailTable && !cards) return <span className={income ? "order-cashflow-income" : "order-cashflow-expense"}>{label}</span>;
        if (desktopEntry) return <span className={income ? "cashflow-income" : "cashflow-expense"}>{label}</span>;
        return cards ? <StatusTag status={value} label={label} color={income ? "green" : "red"} /> : label;
      } },
    { title: "金额", dataIndex: "amount", width: desktopEntry ? 165 : 105, className: "order-cashflow-amount", align: "right", render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="amount" rules={requiredPositiveMoneyRules("金额")}><MoneyInput aria-label="编辑金额" /></Form.Item> : editCells.get(row.id)?.amount ?? <MoneyText value={value} yuan={showYuan} /> },
    { title: "支付凭证", key: "proof_files", width: typeof orderEditor === "function" || target ? 246 : 126, render: (_, row) =>
      (typeof orderEditor === "function" || target?.id === row.id) && row.can_edit_proof
        ? <CashflowProofField key={row.flow_no} number={row.flow_no} />
        : <CashflowProof number={row.flow_no} order /> },
    { title: "资金账户", dataIndex: "pool_name", width: 150, className: "order-cashflow-pool",
      render: (name: string, row) => target?.id === row.id && row.pool_id != null
        ? <Form.Item name="pool_id">
            {poolsLoading ? <DetailLoading compact message="正在加载资金账户…" />
              : poolError ? <span>{row.pool_name || "原资金账户"}</span>
              : <CashflowPoolSelect row={row} pools={pools} />}
          </Form.Item>
        : editCells.get(row.id)?.pool ?? (name || "-") },
    { title: "创建时间", dataIndex: "created_at", width: desktopEntry ? 220 : 165, className: "order-cashflow-time ui-table-date", render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="created_at" rules={[{ required: true, message: "请选择创建时间" }]} getValueProps={dateValueProps} getValueFromEvent={(date) => date?.format("YYYY-MM-DDTHH:mm:ss") ?? undefined}><DateField aria-label="编辑创建时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" /></Form.Item>
      : editCells.get(row.id)?.created_at ?? dayjs(value).format("YYYY-MM-DD HH:mm") },
    { title: "操作人", dataIndex: "operator", width: 125, className: "order-cashflow-operator", render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="operator_user_ids"><EmployeeSelectControl aria-label="编辑操作人" mode="multiple" placeholder="选择操作人" employees={users} /></Form.Item> : editCells.get(row.id)?.operator ?? (value || "-") },
    ...(noteLast ? [noteColumn] : []),
    { title: "操作", key: "actions", width: desktopEntry ? 140 : 120, render: (_, row) => row.kind === "OTHER" ? "-" : target?.id === row.id
      ? <Space><PermissionButton permission="order.event.post" size="small" type="primary" disabled={poolUnavailable} loading={write.pending} onClick={() => void save()}>保存</PermissionButton><PermissionButton permission="order.event.post" size="small" disabled={write.pending} onClick={() => { setTarget(null); if (error && !refresh.current.pending) setRevision((value) => value + 1); setError(null); }}>取消</PermissionButton></Space>
      : <Space><PermissionButton permission="order.event.post" type={desktopEntry ? "link" : "default"} size="small" disabled={editDisabled || write.pending || Boolean(target)} onClick={() => { setError(null); form.setFieldsValue({ pool_id: row.pool_id, amount: row.amount, created_at: row.created_at, operator_user_ids: row.operator_user_ids, note: row.note }); setTarget(row); }}>编辑</PermissionButton></Space> },
  ];

  const loadFailed = !details && Boolean(error);
  const summaryStatus = loading ? "loading" : details && !summaryStale ? "ready" : "unavailable";
  const emptyEntry = desktopEntry && canRead && summaryStatus === "ready" && !error && rows.length === 0;
  const table = {
    ariaLabel: "资金明细表",
    columns: columns.filter((column) => column.key !== "actions" || (!orderEditor && canEdit && rows.some((row) => row.kind !== "OTHER"))),
    rows, rowKey: "id", loading, loadFailed,
    scroll: { x: desktopEntry ? (target ? 1376 : 1211) : 960 }, emptyText: loadFailed ? "资金明细加载失败" : "暂无资金明细",
  };
  const title = scope === "manual" ? "资金收支明细" : "资金明细";
  const summary = details?.summary;
  const totals = canRead && (
    <AmountCountSummary status={summaryStatus} separateCounts={mobile && !cards} yuan={showYuan} items={[
      { label: "总支出", countLabel: "支出", amount: summary?.total_out, count: summary?.count_out, direction: "expense" },
      { label: "总收入", countLabel: "收入", amount: summary?.total_in, count: summary?.count_in, direction: "income" },
    ]} />
  );
  return <RegistrationHistory title="历史明细">
    <section className="ui-form-spaced cashflow-details" aria-label="资金明细">
      {showTitle && !cards && !desktopEntry && (mobile ? <Typography.Text strong>{title}</Typography.Text> : <DetailSectionHeading title={title} />)}
      {desktopEntry && showTitle ? <RegistrationHistoryTitle title={title}>
        {totals && <Popover content={totals} trigger={["hover", "focus", "click"]}>
          <button type="button" className="cashflow-count">{summaryStatus === "ready" ? `共 ${rows.length} 笔` : summaryStatus === "loading" ? "加载中…" : "汇总不可用"}</button>
        </Popover>}
      </RegistrationHistoryTitle> : totals}
      {!canRead ? <Typography.Text type="secondary">无权查看资金明细</Typography.Text> : null}
      <ErrorBanner error={error} onRetry={!target ? () => setRevision((value) => value + 1) : undefined} retrying={loading} />
      {target?.pool_id != null && Boolean(poolError) && (
        <ErrorBanner error={{ ...normalizeError(poolError), message: "资金账户加载失败" }}
          onRetry={() => void reloadPools().catch(() => undefined)} retryText="重试资金账户" retrying={poolsLoading} />
      )}
      {canRead && !emptyEntry ? <Form form={form} name={`cashflow-edit-${formId}`} component={false}
        disabled={orderEditor ? undefined : editDisabled || write.pending} onValuesChange={() => onDirtyChange?.(true)}>
        {showDetailTable && loading && !details ? <div role="status" aria-label="正在加载资金明细"><H5ListSkeleton rows={2} /></div> : showDetailTable ? <H5DetailTable {...table} records={target || typeof orderEditor === "function" ? "edit" : true} compact className="cashflow-details-table" />
          : <DataTable {...table} desktopDetail className="cashflow-details-table ui-editable-records" pagination={false} size="small"
            h5Summary={["amount", "direction", "pool_name", "created_at", "operator", "note", "actions"]} />}
      </Form> : null}
    </section>
  </RegistrationHistory>;
}
