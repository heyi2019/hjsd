import { Descriptions, Flex } from "antd";
import { isAxiosError } from "axios";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import { MoneyText } from "@/shared/ui/MoneyText";
import { StatusTag } from "@/shared/ui/StatusTag";
import { AllocationFocus } from "./allocationFocus";
import { useContext, useEffect, useRef, useState } from "react";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ALLOCATION_TYPE_LABEL } from "@/business/profit_allocation/allocationHelpers";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import type { ProfitAllocationList } from "@/shared/api/types/profitAllocation";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { money } from "@/shared/lib/format";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { profitRuleLabel } from "@/shared/lib/labels";
import { useSession } from "@/shared/state/session";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { OrderDetailSection, type OrderEmployeeOption } from "./OrderDetail.shared";
import { OrderDetailDescriptions } from "./OrderDetailDescriptions";

type Props = { orderId: number; employees?: OrderEmployeeOption[]; refreshKey: unknown };

export function OrderDetailAllocationSection(props: Props) {
  const { can, dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const focused = useContext(AllocationFocus) === props.orderId;
  const [open, setOpen] = useState(focused);
  if (import.meta.env.MODE === "guest" || !canViewOrderAllocation(can)) return null;
  return <OrderDetailSection title="分润信息" className="order-detail__section--allocation" mobileLazy={!focused}
    aside={!mobile && <LocalActionButton type="link" aria-label={open ? "收起分润信息" : "展开分润信息"}
      onView={() => setOpen(!open)}>{open ? "收起" : "展开"}</LocalActionButton>}>
    {(mobile || open) && <AllocationDetails key={`${dataOwnerKey}:${props.orderId}`} {...props} />}
  </OrderDetailSection>;
}

function AllocationDetails({ orderId, employees, refreshKey }: Props) {
  const mobile = useH5Viewport();
  const focused = useContext(AllocationFocus) === orderId;
  const section = useRef<HTMLDivElement>(null);
  const fallback = useEmployeeOptions(employees == null);
  const names = employees ?? fallback.employees;
  const session = useRequestSession(refreshKey);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ProfitAllocationList>();
  const [error, setError] = useState<NormalizedError>();
  useEffect(() => {
    const token = session.start();
    setLoading(true);
    setError(undefined);
    void profitAllocationApi.allocations(orderId).then(data => {
      if (data.items.some(item => item.order_id !== orderId)) throw new Error("分润明细与当前订单不一致");
      if (session.isCurrent(token)) setResult(data);
    }).catch(cause => {
      if (!session.isCurrent(token)) return;
      const failure = normalizeError(cause);
      if ((isAxiosError(cause) && [401, 403, 404].includes(cause.response?.status ?? 0))
        || ["AUTH_REQUIRED", "PERMISSION_DENIED", "TOKEN_EXPIRED"].includes(failure.code ?? "")) setResult(undefined);
      setError(failure);
    }).finally(() => {
      if (session.isCurrent(token)) setLoading(false);
    });
    return session.invalidate;
  }, [session, refreshKey, orderId, attempt]);
  useEffect(() => {
    if (!focused || !result) return;
    const frame = requestAnimationFrame(() => section.current?.closest(".order-detail__section")?.scrollIntoView?.({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [focused, result]);
  const warning = error && <ErrorBanner error={result ? { ...error, message: "刷新失败，当前显示上次分润数据。" + error.message } : error}
    onRetry={() => setAttempt(value => value + 1)} />;
  if (!result) return warning ?? <DetailLoading compact message="正在加载分润信息…" />;
  const status = result.needs_adjustment ? "待调整" : result.items.length ? "已分润"
    : result.allocation_allowed && result.rule_configured ? "待分润" : "暂不可分润";
  const fields = [
    ...(result.allocation_allowed || result.items.length ? [
      { key: "profit", label: "订单利润", value: <MoneyText yuan strong value={result.order_profit} />, wide: true },
    ] : []),
    { key: "status", label: "分润状态", value: <StatusTag status={status} label={status} color={status === "已分润" ? "green" : "orange"} /> },
    { key: "rule", label: "分润规则", value: result.profit_rule ? profitRuleLabel(result.profit_rule,
      result.order_profit.startsWith("-") ? "LOSS" : "PROFIT") : "未匹配" },
    ...(result.allocation_block_reason ? [
      { key: "reason", label: "说明", value: result.allocation_block_reason, wide: true },
    ] : []),
  ];
  return <Flex ref={section} vertical gap="small" aria-busy={loading} className="order-detail__meta">
    {warning}
    {loading && <span role="status" className="muted">正在更新分润信息…</span>}
    {mobile ? <H5DetailFields fields={fields} /> :
      <OrderDetailDescriptions columns={3}>{fields.map(field =>
        <Descriptions.Item key={field.key} label={field.label}>{field.value}</Descriptions.Item>)}</OrderDetailDescriptions>}
    {result.items.length > 0 && <H5DetailTable compact className="order-allocation-table" ariaLabel="分润明细"
      rows={result.items} rowKey="id" scroll={{ x: "100%" }} columns={[
        { title: "分润对象", key: "recipient", align: "left", render: (_, item) => {
          if (item.user_id == null) return "公司";
          const name = names.find(employee => employee.id === item.user_id)?.display_name ?? "员工 #" + item.user_id;
          return <>{name}{item.allocation_type && <span className="muted"> · {ALLOCATION_TYPE_LABEL[item.allocation_type]}</span>}</>;
        } },
        { title: "比例", dataIndex: "effective_rate", align: "right", width: "25%",
          render: (rate?: string) => rate == null ? "—" : money(rate) + "%" },
        { title: "分润金额", dataIndex: "allocation_amount", align: "right", width: "35%",
          render: (amount?: string) => <MoneyText yuan value={amount} /> },
      ]} />}
  </Flex>;
}
