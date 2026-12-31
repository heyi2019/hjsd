import { AllocationFocus } from "./allocationFocus";
import { DetailLoading } from "@/shared/ui/PageLoading";
import type { OrderDetailRead } from "./orderDetailRead";
import "@/shared/ui/modals/RegistrationDesign.css";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { FileTextOutlined } from "@ant-design/icons";
import { useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { H5AccountSummary } from "@h5/business/shared/order_detail/H5AccountSummary";
import { OrderDetail, UnboundOrderDetail, preloadLedgerDetail, preloadUnboundDetail } from "./LedgerOrderDetail";
import { partyDetailPath } from "@/shared/lib/partyNavigation";
import "./OrderDetailDialog.css";
import "@h5/business/shared/order_detail/H5OrderDetail.css";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { normalizeError } from "../../../shared/api/client";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import { H5OrderEmployeesContext } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import type { Order } from "../../../shared/api/types/orders";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { money } from "@/shared/lib/format";
import { ErrorBanner } from "../../../shared/ui";

export function OrderDetailDialog({ orderId, focusAllocation, initialRead, onClose, onPartyNavigate, onChanged }: { orderId: number; focusAllocation?: boolean; initialRead?: OrderDetailRead; onClose: () => void; onPartyNavigate?: (path: string) => void; onChanged?: () => void }) {
  const mobile = useH5Viewport();
  const [heading] = useState(() => mobile ? initialRead?.heading ?? ordersApi.cachedOrderHeading?.(orderId) : null);
  const [detail, setDetail] = useState<AccountExecutionDetail | null>(null);
  const deferredDetail = useDeferredValue(mobile ? detail : null);
  // 手机摘要不需要员工名单。交付负责人和可编辑流水共用首次展开时读取的名单。
  const [employeeOrder, setEmployeeOrder] = useState<number | null>(null);
  const { employees, error: employeeCause, loading: employeesLoading, reloadFresh } = useEmployeeOptions(!mobile || !!focusAllocation || employeeOrder === orderId);
  const employeeError = employeeCause ? normalizeError(employeeCause) : null;
  const requestEmployees = useCallback(() => setEmployeeOrder(orderId), [orderId]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unbound, setUnbound] = useState<Order | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resolvedOrderId, setResolvedOrderId] = useState<number | null>(null);
  const session = useRequestSession(orderId);
  const currentView = useRef({ orderId, detail });
  currentView.current = { orderId, detail };

  useEffect(() => {
    void preloadLedgerDetail();
    const token = session.start();
    setLoading(true);
    setError(null);
    setUnbound(null);
    setResolvedOrderId(previous => previous === orderId ? previous : null);
    const request = attempt === 0 && initialRead?.orderId === orderId
      ? initialRead.request : ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true });
    void request.then((result) => {
      if (session.isCurrent(token)) setDetail(result);
    }).catch(async (cause: unknown) => {
      if (!session.isCurrent(token)) return;
      setDetail(null);
      const { code, message } = normalizeError(cause);
      // 未绑定订单的执行详情返回资源不存在。连接失败或服务错误应在原弹窗重试。
      if (code !== "RESOURCE_NOT_FOUND") {
        setError(message);
        return;
      }
      try {
        void preloadUnboundDetail();
        const order = await ordersApi.get(orderId, { fresh: true });
        if (session.isCurrent(token)) {
          if (order.id === orderId && order.account_id == null) setUnbound(order);
          else setError(message);
        }
      } catch {
        if (session.isCurrent(token)) setError(message);
      }
    }).finally(() => {
      if (session.isCurrent(token)) { setResolvedOrderId(orderId); setLoading(false); }
    });
    return session.invalidate;
  }, [orderId, attempt, initialRead, session]);

  const [ledger, setLedger] = useState<Order | null>(null);
  const ledgerSession = useRequestSession(orderId);
  useEffect(() => {
    setLedger(null);
    if (!mobile) return;
    const token = ledgerSession.start();
    const pending = attempt === 0 && initialRead?.orderId === orderId ? initialRead.ledger : undefined;
    void (pending ?? ordersApi.ledgerRow(orderId)).then(row => {
      if (ledgerSession.isCurrent(token)) setLedger(row);
    }).catch(() => undefined);
    return ledgerSession.invalidate;
  }, [mobile, orderId, attempt, initialRead, ledgerSession]);

  const row = ledger?.id === orderId ? ledger : null;
  const preview = attempt === 0 && heading?.orderId === orderId ? heading : null;
  const order = detail?.orders.find(item => item.order_id === orderId);
  const source = attempt === 0 && initialRead?.orderId === orderId ? initialRead.sourcePreview : undefined;
  const loadingContent = source ? (
    <div className={mobile ? "h5-account-summary" : "order-detail-design__summary"} aria-label="订单摘要" role="group" aria-busy="true">
      <div><span>订单编号</span><strong>{source.number}</strong></div>
      {"tradeDate" in source
        ? <div><span>交易日期</span><strong>{source.tradeDate}</strong></div>
        : "dateLabel" in source
          ? <div><span>{source.dateLabel}</span><strong>{source.date}</strong></div>
          : <div><span>核算日期</span><strong>{source.accountingDate}</strong></div>}
      <div role="status"><span>{"tradeDate" in source ? "档案摘要" : "报表摘要"}</span><span>正在更新订单详情…</span></div>
    </div>
  ) : preview ? (
    <div className="h5-account-summary" role="status" aria-busy="true">
      <div><span>订单编号</span><strong>{preview.number}</strong></div>
      <span>正在更新订单详情…</span>
    </div>
  ) : <DetailLoading message="正在加载订单详情…" />;
  return (
    <AllocationFocus.Provider value={focusAllocation ? orderId : null}>
    <FeatureModal presentation="detail" open wrapClassName={mobile ? "order-detail-dialog h5-order-detail" : "order-detail-dialog registration-design desktop-form-dialog order-detail-design"} title={<OverlayTitle icon={<FileTextOutlined />}>订单详情</OverlayTitle>} onCancel={onClose} footer={null} width={mobile ? "100%" : 940} destroyOnHidden>
      {resolvedOrderId !== orderId || (loading && !detail) ? loadingContent : unbound ? <UnboundOrderDetail orderId={orderId} initialOrder={unbound} /> : error || !detail ? (
        <ErrorBanner error={{ message: error ?? "订单详情加载失败" }} onRetry={() => setAttempt((n) => n + 1)} />
      ) : <>
        {employeeError && <ErrorBanner error={{ ...employeeError, message: `员工目录加载失败：${employeeError.message}` }}
          retrying={employeesLoading} onRetry={() => void reloadFresh().catch(() => undefined)} />}
        {mobile ? <H5AccountSummary order={row}
        sold={row ? undefined : detail.account.status === "SOLD"} operator={order?.operator} entryAt={detail.account.inventory_entry_at}
        number={order?.order_no ?? detail.account.source_order_no ?? "—"} cost={detail.account.cost_amount} />
        : <div className="order-detail-design__summary" aria-label="订单摘要" role="group">
        <div><span>订单编号</span><strong>{order?.order_no ?? detail.account.source_order_no ?? "—"}</strong></div>
        <div><span>游戏类型</span><strong>{order?.game_type_label ?? "—"}</strong></div>
        <div><span>游戏账号</span><strong>{detail.account.game_account || "—"}</strong></div>
        <div><span>账号成本</span><strong>{detail.account.cost_amount == null ? "—" : `¥${money(detail.account.cost_amount)}`}</strong></div>
      </div>}{mobile && deferredDetail !== detail ? <DetailLoading message="正在加载订单详情…" /> : (
        <H5OrderEmployeesContext.Provider value={requestEmployees}>
          <OrderDetail tabbed onCashflowChanged={() => {
            if (currentView.current.orderId === orderId && currentView.current.detail === detail) setAttempt((n) => n + 1);
            onChanged?.();
          }} row={detail.account} detail={detail} contextOrderId={orderId} loading={loading} employees={employees} onPartyClick={onPartyNavigate ? (party) => onPartyNavigate(partyDetailPath(party.entityType, party.id, false)) : undefined} />
        </H5OrderEmployeesContext.Provider>
      )}</>}
    </FeatureModal>
    </AllocationFocus.Provider>
  );
}
