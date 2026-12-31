import { DeleteOutlined, EditOutlined, FileTextOutlined, PlusOutlined, UndoOutlined } from "@ant-design/icons";
import { Pagination, Popover } from "antd";
import { useEffect, useState } from "react";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { auditApi } from "@/shared/api/reports.api";
import type { AuditLogRow } from "@/shared/api/types/ops";
import { PERMISSION_LABEL } from "@/shared/lib/labels";
import { auditReason } from "./auditLabels";

const icons = { create: PlusOutlined, edit: EditOutlined, remove: DeleteOutlined, reset: UndoOutlined, other: FileTextOutlined };

function actionKind(action: string) {
  if (/(^|_)RESET(_|$)/.test(action)) return "reset";
  if (/(^|_)(DELETE|REMOVE)(_|$)/.test(action)) return "remove";
  if (/(^|_)(CREATE|ADD)(_|$)/.test(action)) return "create";
  if (/(^|_)(UPDATE|EDIT|CHANGE|DISABLE|DEFAULT)(_|$)/.test(action)) return "edit";
  return "other";
}

export function AuditAction({ action, label, mobile }: { action: AuditLogRow["action"]; label: string; mobile: boolean }) {
  const kind = actionKind(action?.toUpperCase() ?? "");
  const Icon = icons[kind];
  return <span className="audit-action" data-action={action} data-kind={kind}>
    <Icon aria-hidden className={mobile ? "h5-audit-icon" : undefined} /><span>{label}</span>
  </span>;
}

// 快照可能包含凭据、联系方式或嵌套业务数据。只比较两侧均已返回的已知字段。
const fields = {
  name: "名称", is_zero_principal: "零本金", label: "显示名称", is_active: "启用状态", is_default: "默认项",
  is_visible: "是否显示", is_required: "必填", sort_order: "排序号", status: "状态",
  amount: "金额", refund_amount: "退款金额", paid_total: "累计收款", pay_day: "发薪日",
};

function describe(key: keyof typeof fields, value: unknown, entity: string) {
  if (value === null) return "未设置";
  if (key.startsWith("is_") && typeof value === "boolean") return value ? "是" : "否";
  if (key === "status" && (value === "ACTIVE" || value === "DISABLED")) return value === "ACTIVE" ? "启用" : "停用";
  if (key === "name" && /^(role|pool|Pool|GameTypeOption|OrderTypeDef|game_type|order_type|option_set|team|system_branding)$/.test(entity)
      && typeof value === "string") return value || "空";
  if (key === "label" && /^(order_form_field|order_form_section|list_column_config|option_set)$/.test(entity)
      && typeof value === "string") return value || "空";
  if (["amount", "refund_amount", "paid_total", "sort_order", "pay_day"].includes(key)
      && (typeof value === "number" || typeof value === "string") && /^-?\d+(\.\d+)?$/.test(String(value))) return String(value);
}

function profitChanges(previous: Record<string, unknown>, next: Record<string, unknown>) {
  const amount = (value: unknown) => typeof value === "string" && /^-?\d+(\.\d{1,2})?$/.test(value) ? value : undefined;
  const from = amount(previous.profit);
  const to = amount(next.profit);
  if (!from || !to) return [];
  const items = [{ label: "订单利润", from, to }];
  function shares(data: Record<string, unknown>) {
    const values = new Map<number | null, { name: string; amount: string }>();
    if (Array.isArray(data.shares)) for (const row of data.shares) {
      const value = amount(row?.amount);
      if (value && typeof row.name === "string" && (row.user_id === null || Number.isInteger(row.user_id))) {
        values.set(row.user_id, { name: row.user_id === null ? "公司" : row.name, amount: value });
      }
    }
    return values;
  }
  const oldShares = shares(previous);
  const newShares = shares(next);
  const state = (data: Record<string, unknown>) => data.locked ? "工资已锁定" : data.suspended ? "暂停分润"
    : data.needs_adjustment ? "待调整" : Array.isArray(data.shares) && data.shares.length ? "已分润" : "未分润";
  if (state(previous) !== state(next) || previous.locked || next.locked || next.suspended || next.needs_adjustment) {
    items.push({ label: "分润状态", from: state(previous), to: state(next) });
  }
  if (Array.isArray(next.share_changes) && next.share_changes.length) return items;
  for (const id of new Set([...oldShares.keys(), ...newShares.keys()])) {
    const old = oldShares.get(id);
    const current = newShares.get(id);
    items.push({ label: current?.name ?? old!.name, from: old?.amount ?? "—", to: current?.amount ?? "—" });
  }
  return items;
}

function changes({ before, after, entity_type, action }: AuditLogRow) {
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return [];
  const previous = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  if (entity_type === "order" && action === "PROFIT_ALLOCATION_SET" && next.change_kind) {
    // 不同动作的人数可能变化，按动作对齐，避免把移除的人员与公司行配对。
    const lines = (snapshot: Record<string, unknown>) => {
      const result = new Map<string, string>();
      const counts = new Map<string, number>();
      if (Array.isArray(snapshot.allocations)) for (const row of snapshot.allocations) {
        if (typeof row?.detail !== "string") continue;
        const type = row.allocation_type ?? (row.user_id === null ? "COMPANY" : "PERSON");
        const index = counts.get(type) ?? 0;
        counts.set(type, index + 1);
        result.set(`${type}-${index}`, row.detail);
      }
      return result;
    };
    const old = lines(previous);
    const current = lines(next);
    return [...new Set([...old.keys(), ...current.keys()])].map((key, index) => ({
      label: `分润明细 ${index + 1}`, from: old.get(key) ?? (old.size ? "—" : "未分润"),
      to: current.get(key) ?? (current.size ? "—" : "未分润"),
    }));
  }
  if (entity_type === "order" && action === "ORDER_PROFIT_CHANGE") return profitChanges(previous, next);
  const items = (Object.keys(fields) as (keyof typeof fields)[]).flatMap(key => {
    const from = describe(key, previous[key], entity_type ?? "");
    const to = describe(key, next[key], entity_type ?? "");
    return from && to && from !== to ? [{ label: fields[key], from, to }] : [];
  });
  // 仅核对服务端下发的角色快照。忽略排序及未知权限，不透出内部编码。
  if (entity_type === "role" && Array.isArray(previous.permissions) && Array.isArray(next.permissions)) {
    const beforeCodes = new Set(previous.permissions);
    const afterCodes = new Set(next.permissions);
    const removed: string[] = [];
    const added: string[] = [];
    for (const [code, label] of Object.entries(PERMISSION_LABEL)) {
      if (beforeCodes.has(code) === afterCodes.has(code)) continue;
      (beforeCodes.has(code) ? removed : added).push(label);
    }
    if (removed.length || added.length) {
      items.push({ label: "权限差异", from: removed.join("、") || "—", to: added.join("、") || "—" });
    }
  }
  return items;
}

function ShareChanges({ data }: { data: Record<string, unknown> }) {
  if (!Array.isArray(data.share_changes) || !data.share_changes.length) return null;
  return <>
    {data.share_changes.map((line, index) => typeof line?.name === "string" &&
      [line.before, line.after, line.delta].every(value => typeof value === "string" && /^[+-]?\d+\.\d{2}$/.test(value)) &&
      <div key={index}><span>{line.name}</span><span>{line.before}元</span>
        <strong>{line.after}元（{line.delta}元）</strong></div>)}
  </>;
}

function RuleOrders({ batch }: { batch: string }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Awaited<ReturnType<typeof auditApi.list>> | null>();
  useEffect(() => {
    let active = true;
    auditApi.list({ rescale_batch: batch, limit: 10, offset: (page - 1) * 10 })
      .then(data => { if (active) setResult(data); }, () => { if (active) setResult(null); });
    return () => { active = false; };
  }, [batch, page]);
  if (result === null) return <p>订单加载失败，请关闭后重试</p>;
  if (!result) return <DetailLoading compact message="正在加载订单…" />;
  if (!result.items.length) return <p>暂无可查看的重算订单</p>;
  return <>
    {result.items.map(row => {
      const data = row.after as Record<string, unknown>;
      return <section key={row.id}><strong>{row.entity_id}</strong>
        <div className="audit-change-detail">
          <div><span>人员</span><span>调整前</span><span>调整后（增减）</span></div>
          <ShareChanges data={data} />
          {typeof data.cause === "string" && <p>{data.cause}</p>}
        </div></section>;
    })}
    <Pagination simple hideOnSinglePage total={result.total} current={page} pageSize={10}
      onChange={value => { setResult(undefined); setPage(value); }} />
  </>;
}

export function AuditChange({ row }: { row: AuditLogRow }) {
  const items = changes(row);
  const reason = auditReason(row.reason ?? null);
  const data = (row.after ?? {}) as Record<string, unknown>;
  const batch = row.entity_type === "profit_allocation_rule" && row.action === "POLICY_CHANGE"
    && typeof data.rescale_batch === "string" ? data.rescale_batch : undefined;
  const allocation = row.entity_type === "order" && ["PROFIT_ALLOCATION_SET", "ORDER_PROFIT_CHANGE"].includes(row.action ?? "");
  if (!items.length && !batch) return reason;
  return <div className="audit-change">
    <Popover trigger="click" destroyOnHidden title={batch ? "规则重算订单" : "变更详情"} content={
      batch ? <section className="audit-rule-orders"><RuleOrders key={batch} batch={batch} /></section>
      : <div className="audit-change-detail">
      <div><span>字段</span><span>修改前</span><span>修改后</span></div>
      {items.map((item, index) => <div key={item.label + index}><span>{item.label}</span><span>{item.from}</span><strong>{item.to}</strong></div>)}
      {allocation && <ShareChanges data={data} />}
      {allocation && typeof data.cause === "string" ? <p>{data.cause}</p> : row.reason && <p>{reason}</p>}
    </div>}>
      <button type="button" className="audit-object-link" aria-label={batch ? "查看重算订单" : "查看变更详情"} onClick={event => event.stopPropagation()}>
        {batch ? "查看重算订单" : <>{items[0].label}变更{items.length > 1 && `等 ${items.length} 项`}</>}
      </button>
    </Popover>
    {row.reason && <span>{reason}</span>}
  </div>;
}
