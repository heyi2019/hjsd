import { Button, Modal, Spin, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { OrderDetail } from "./OrderDetail";
import "./OrderDetailDialog.css";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import { normalizeError } from "../../../shared/api/client";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { EmployeeOption } from "../../../shared/api/types/org";
import type { Order } from "../../../shared/api/types/orders";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useMobileViewport } from "../../../shared/hooks/useMobileViewport";
import { UnboundOrderDetail } from "../../orders/UnboundOrderDetail";

export function OrderDetailDialog({ orderId, onClose, onPartyNavigate, onChanged }: { orderId: number; onClose: () => void; onPartyNavigate?: (path: string) => void; onChanged?: () => void }) {
  const mobile = useMobileViewport();
  const [detail, setDetail] = useState<AccountExecutionDetail | null>(null);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unbound, setUnbound] = useState<Order | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resolvedOrderId, setResolvedOrderId] = useState<number | null>(null);
  const session = useRequestSession(orderId);
  const currentView = useRef({ orderId, detail });
  currentView.current = { orderId, detail };

  useEffect(() => {
    const token = session.start();
    setDetail(null);
    setLoading(true);
    setError(null);
    setUnbound(null);
    setResolvedOrderId(null);
    void ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true }).then((result) => {
      if (session.isCurrent(token)) setDetail(result);
    }).catch(async (cause: unknown) => {
      if (!session.isCurrent(token)) return;
      const message = normalizeError(cause).message;
      try {
        const order = await ordersApi.get(orderId, { fresh: true });
        if (session.isCurrent(token)) {
          if (order.account_id == null) setUnbound(order);
          else setError(message);
        }
      } catch {
        if (session.isCurrent(token)) setError(message);
      }
    }).finally(() => {
      if (session.isCurrent(token)) { setResolvedOrderId(orderId); setLoading(false); }
    });
    void employeesApi.list().then((result) => {
      if (session.isCurrent(token)) setEmployees(result);
    }).catch(() => undefined);
    return session.invalidate;
  }, [orderId, attempt, session]);

  return (
    <Modal open wrapClassName={mobile ? "order-detail-dialog mobile-order-detail" : "order-detail-dialog"} title="订单详情" onCancel={onClose} footer={null} width={mobile ? "100%" : 1200} destroyOnHidden>
      {loading || resolvedOrderId !== orderId ? <div className="order-detail-dialog__loading"><Spin /></div> : unbound ? <UnboundOrderDetail orderId={orderId} initialOrder={unbound} /> : error || !detail ? (
        <div><Typography.Text type="warning">{error ?? "订单详情加载失败"}</Typography.Text><Button type="link" onClick={() => setAttempt((n) => n + 1)}>重试</Button></div>
      ) : <OrderDetail onCashflowChanged={() => {
        if (currentView.current.orderId === orderId && currentView.current.detail === detail) setAttempt((n) => n + 1);
        onChanged?.();
      }} row={detail.account} detail={detail} contextOrderId={orderId} loading={false} employees={employees} onPartyClick={onPartyNavigate ? (party) => onPartyNavigate(`/customers?${party.entityType === "customer" ? "customer_id" : "counterparty_id"}=${party.id}`) : undefined} />}
    </Modal>
  );
}
