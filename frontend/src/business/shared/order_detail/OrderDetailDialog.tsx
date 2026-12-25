import "@/shared/ui/modals/RegistrationDesign.css";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { FileTextOutlined } from "@ant-design/icons";
import { Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import { OrderDetail } from "./OrderDetail";
import { partyDetailPath } from "@/shared/lib/partyNavigation";
import "./OrderDetailDialog.css";
import "@h5/business/shared/order_detail/H5OrderDetail.css";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import { normalizeError } from "../../../shared/api/client";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { EmployeeOption } from "../../../shared/api/types/org";
import type { Order } from "../../../shared/api/types/orders";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { UnboundOrderDetail } from "../../orders/UnboundOrderDetail";
import { ErrorBanner } from "../../../shared/ui";

export function OrderDetailDialog({ orderId, onClose, onPartyNavigate, onChanged }: { orderId: number; onClose: () => void; onPartyNavigate?: (path: string) => void; onChanged?: () => void }) {
  const mobile = useH5Viewport();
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
    <FeatureModal presentation="detail" open wrapClassName={mobile ? "order-detail-dialog h5-order-detail" : "order-detail-dialog registration-design desktop-form-dialog order-detail-design"} title={<OverlayTitle icon={<FileTextOutlined />}>订单详情</OverlayTitle>} onCancel={onClose} footer={null} width={mobile ? "100%" : 940} destroyOnHidden>
      {loading || resolvedOrderId !== orderId ? <div className="order-detail-dialog__loading"><Spin /></div> : unbound ? <UnboundOrderDetail orderId={orderId} initialOrder={unbound} /> : error || !detail ? (
        <ErrorBanner error={{ message: error ?? "订单详情加载失败" }} onRetry={() => setAttempt((n) => n + 1)} />
      ) : <><div className="order-detail-design__summary" aria-label="订单摘要" role="group">
        <div><span>订单编号</span><strong>{detail.orders.find((order) => order.order_id === orderId)?.order_no ?? detail.account.source_order_no ?? "—"}</strong></div>
        <div><span>游戏类型</span><strong>{detail.orders.find((order) => order.order_id === orderId)?.game_type_label ?? "—"}</strong></div>
        <div><span>游戏账号</span><strong>{detail.account.game_account || "—"}</strong></div>
        <div><span>账号成本</span><strong>{detail.account.cost_amount == null ? "—" : `¥${detail.account.cost_amount}`}</strong></div>
      </div><OrderDetail tabbed onCashflowChanged={() => {
        if (currentView.current.orderId === orderId && currentView.current.detail === detail) setAttempt((n) => n + 1);
        onChanged?.();
      }} row={detail.account} detail={detail} contextOrderId={orderId} loading={false} employees={employees} onPartyClick={onPartyNavigate ? (party) => onPartyNavigate(partyDetailPath(party.entityType, party.id, false)) : undefined} /></>}
    </FeatureModal>
  );
}
