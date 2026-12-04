import { Form, Input, Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { useEffect, useId, useRef, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { orderCashflowsApi, type OrderCashflowDetail, type OrderCashflowSnapshot } from "../../shared/api/orderCashflows.api";
import type { EmployeeOption } from "../../shared/api/types/org";
import { EmployeeSelectControl } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useKeyedAsyncAction } from "../../shared/hooks/useKeyedAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { moneyRules } from "../../shared/lib/validators";
import { CASHFLOW_CATEGORY_LABEL } from "../../shared/lib/labels";
import { ConfirmButton, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, dateValueProps } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { useSession } from "../../shared/state/session";
import "./cashflow-details.css";

function snapshot(row: OrderCashflowDetail): OrderCashflowSnapshot {
  return { amount: row.amount, created_at: row.created_at, operator_user_ids: row.operator_user_ids, note: row.note, pool_id: row.pool_id, direction: row.direction };
}

export function CashflowDetails({ orderId, users, onChanged, onBusyChange, refreshKey, scope, showTitle = true, showSummary = false }: {
  orderId: number; users: EmployeeOption[]; onChanged: () => void | Promise<void>;
  scope: "all" | "manual";
  onBusyChange?: (busy: boolean) => void; refreshKey?: unknown; showTitle?: boolean; showSummary?: boolean;
}) {
  const { can } = useSession();
  const canRead = can("finance.read");
  const [rows, setRows] = useState<OrderCashflowDetail[]>([]);
  const [target, setTarget] = useState<OrderCashflowDetail | null>(null);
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
    if (!Object.is(refresh.current.key, refreshKey)) {
      refresh.current = { key: refreshKey, pending: true };
    }
    if (refresh.current.pending && !target && !write.pending) {
      refresh.current.pending = false;
      setRevision((value) => value + 1);
    }
  }, [refreshKey, target, write.pending]);
  useEffect(() => { onBusyChange?.(write.pending); }, [onBusyChange, write.pending]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  useEffect(() => {
    const token = request.start();
    if (!canRead) { setLoading(false); setRows([]); return request.invalidate; }
    setLoading(true);
    setError(null);
    setRows([]);
    setTarget(null);
    void orderCashflowsApi.listDetails(orderId, scope).then((items) => {
      if (!Array.isArray(items)) throw new Error("资金明细数据不可用");
      if (request.isCurrent(token)) setRows(items);
    }).catch((cause) => {
      if (request.isCurrent(token)) setError(normalizeError(cause));
    }).finally(() => {
      if (request.isCurrent(token)) setLoading(false);
    });
    return request.invalidate;
  }, [canRead, orderId, request, revision, scope]);

  const refreshParent = (token: number, flowNo: string) => {
    void Promise.resolve().then(onChanged).catch(() => appMessage.warning(
      `${request.isCurrent(token) ? "" : `${flowNo} `}资金明细已更新，但订单刷新失败，请手动刷新`,
    ));
  };
  const save = async () => {
    if (!target || write.pending) return;
    const token = request.current();
    let values: { amount: string; created_at: string; operator_user_ids?: number[]; note?: string };
    try { values = await form.validateFields(); } catch { return; }
    if (!request.isCurrent(token) || currentTarget.current !== target) return;
    await write.run(async () => {
      try {
        setError(null);
        const updated = await orderCashflowsApi.updateDetail(orderId, target.id, {
          amount: values.amount, created_at: values.created_at, operator_user_ids: values.operator_user_ids ?? [],
          ...(target.kind === "MANUAL" ? { note: values.note } : {}), expected: snapshot(target),
        });
        if (request.isCurrent(token)) {
          setRows((current) => current.map((row) => row.id === updated.id ? updated : row));
          setTarget(null);
        }
        appMessage.success(`${request.isCurrent(token) ? "" : `${target.flow_no} `}资金明细已更新`);
        refreshParent(token, target.flow_no);
      } catch (cause) {
        if (request.isCurrent(token)) setError(normalizeError(cause));
        else appMessage.error(`${target.flow_no}：${normalizeError(cause).message}`);
      }
    });
  };
  const remove = async (row: OrderCashflowDetail) => {
    const token = request.current();
    await write.run(async () => {
      try {
        setError(null);
        await orderCashflowsApi.removeDetail(orderId, row.id, snapshot(row));
        if (request.isCurrent(token)) {
          setRows((current) => current.filter((item) => item.id !== row.id));
          setTarget(null);
        }
        appMessage.success(`${request.isCurrent(token) ? "" : `${row.flow_no} `}误登记已撤销`);
        refreshParent(token, row.flow_no);
      } catch (cause) {
        if (request.isCurrent(token)) setError(normalizeError(cause));
        else appMessage.error(`${row.flow_no}：${normalizeError(cause).message}`);
      }
    });
  };
  const columns: ColumnsType<OrderCashflowDetail> = [
    { title: "收支备注", dataIndex: "note", width: 115, render: (value: string, row) => target?.id === row.id && row.kind === "MANUAL"
      ? <Form.Item name="note" rules={[{ required: true, whitespace: true, message: "请输入收支备注" }]}><Input aria-label="编辑收支备注" /></Form.Item> : value || (row.category ? CASHFLOW_CATEGORY_LABEL[row.category] ?? row.category : "-") },
    { title: "收支", dataIndex: "direction", width: 54, render: (value: string) => value === "IN" ? "收入" : "支出" },
    { title: "金额", dataIndex: "amount", width: 105, render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="amount" rules={[{ required: true, message: "请输入金额" }, ...moneyRules("金额")]}><MoneyInput aria-label="编辑金额" /></Form.Item> : <MoneyText value={value} /> },
    { title: "创建时间", dataIndex: "created_at", width: 165, render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="created_at" rules={[{ required: true, message: "请选择创建时间" }]} getValueProps={dateValueProps} getValueFromEvent={(date) => date?.format("YYYY-MM-DDTHH:mm:ss") ?? undefined}><DateField aria-label="编辑创建时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" /></Form.Item>
      : dayjs(value).format("YYYY-MM-DD HH:mm") },
    { title: "操作人", dataIndex: "operator", width: 125, render: (value: string, row) => target?.id === row.id
      ? <Form.Item name="operator_user_ids"><EmployeeSelectControl aria-label="编辑操作人" mode="multiple" placeholder="选择操作人" employees={users} /></Form.Item> : value || "-" },
    { title: "操作", key: "actions", width: 120, render: (_, row) => row.kind === "OTHER" ? "-" : target?.id === row.id
      ? <Space><PermissionButton permission="order.event.post" size="small" type="primary" loading={write.pending} onClick={() => void save()}>保存</PermissionButton><PermissionButton permission="order.event.post" size="small" disabled={write.pending} onClick={() => { setTarget(null); if (error && !refresh.current.pending) setRevision((value) => value + 1); setError(null); }}>取消</PermissionButton></Space>
      : <Space><PermissionButton permission="order.event.post" size="small" disabled={write.pending} onClick={() => { setError(null); form.setFieldsValue({ amount: row.amount, created_at: row.created_at, operator_user_ids: row.operator_user_ids, note: row.note }); setTarget(row); }}>编辑</PermissionButton>
        <ConfirmButton permission="order.event.post" size="small" danger title="确认删除误登记的收支？" description="删除后将同步撤销对应收支。" okText="确认删除" disabled={write.pending} onConfirm={() => remove(row)}>删除</ConfirmButton></Space> },
  ];

  return <section className="ui-form-spaced cashflow-details" aria-label="资金明细">
    {showTitle ? <Typography.Text strong>{scope === "manual" ? "资金收支明细" : "资金明细"}</Typography.Text> : null}
    {canRead && showSummary ? <CashflowSummary rows={rows} unavailable={loading || Boolean(error)} /> : null}
    {!canRead ? <Typography.Text type="secondary">无权查看资金明细</Typography.Text> : null}
    <ErrorBanner error={error} onRetry={!target ? () => setRevision((value) => value + 1) : undefined} retrying={loading} />
    {canRead ? <Form form={form} name={`cashflow-edit-${formId}`} component={false} disabled={write.pending}>
      <DataTable<OrderCashflowDetail>
        ariaLabel="资金明细表"
        className="cashflow-details-table ui-editable-records"
        mobileSummary={["amount", "direction", "created_at", "operator", "note", "actions"]}
        columns={columns.filter((column) => column.key !== "actions" || (can("order.event.post") && rows.some((row) => row.kind !== "OTHER")))} rows={rows} rowKey="id" size="small"
        pagination={false} loading={loading} scroll={{ x: 684 }}
        emptyText={error ? "资金明细加载失败" : "暂无资金明细"}
        page={1} pageSize={10} total={rows.length} onPageChange={() => undefined}
      />
    </Form> : null}
  </section>;
}

function CashflowSummary({ rows, unavailable }: { rows: OrderCashflowDetail[]; unavailable: boolean }) {
  const totals = (direction: string) => {
    const matching = rows.filter((row) => row.direction === direction);
    const cents = matching.reduce((sum, row) => {
      const [whole, fraction = ""] = row.amount.split(".");
      return sum + BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    }, 0n);
    return { count: matching.length, amount: `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}` };
  };
  const income = totals("IN");
  const expense = totals("OUT");
  return <div className="order-finance-summary">
    <div className="order-finance-summary__item order-finance-summary__item--expense"><span>支出</span><strong>{unavailable ? "—" : expense.count} 笔</strong></div>
    <div className="order-finance-summary__item order-finance-summary__item--income"><span>收入</span><strong>{unavailable ? "—" : income.count} 笔</strong></div>
    <div className="order-finance-summary__item order-finance-summary__item--amount"><span>总支出</span>{unavailable ? "不可用" : <MoneyText value={expense.amount} />}</div>
    <div className="order-finance-summary__item order-finance-summary__item--amount"><span>总收入</span>{unavailable ? "不可用" : <MoneyText value={income.amount} />}</div>
  </div>;
}
