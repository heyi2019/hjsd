import { latestPostedEvent } from "@/business/shared/cancellation/cancellationEvents";
import { proofImagesPayload } from "@/shared/lib/proofImages";
import { activeEmployeeList, activePoolList } from "@/shared/lib/referenceOptions";
import { Form } from "antd";
import dayjs from "dayjs";
import { useEffect, useId, useRef, useState } from "react";
import { installmentsApi } from "../../../shared/api/installments.api";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Pool } from "../../../shared/api/types/finance";
import type { Order } from "../../../shared/api/types/orders";
import { currentDevUser, currentUser, normalizeError } from "../../../shared/api/client";
import { money, today } from "../../../shared/lib/format";
import { compareMoney, isMoneyString } from "../../../shared/lib/money";
import { cancelRefundSuccess } from "@/business/shared/cancellation/cancellationCopy";
import { formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { appMessage } from "../../../shared/ui/appFeedback";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import type { LatestRequest } from "../../../shared/hooks/useLatestRequest";
import { pickCancelableEvent, resolveCancelAmount, resolveCancellationOperators, type CancelFormScope } from "../helpers";

/**
 * 订单「冲销 / 取消」域：普通订单的分笔冲销、原路退款与分期合约取消。
 * 余额一律取后端 event.cancellable_amount，前端只挑事件与顺序，不做第二套金额账。
 */
export function useOrderCancellation(params: {
  selectedOrder: Order | null;
  setSelectedOrder: (order: Order | null) => void;
  load: () => Promise<void>;
  refreshCachedLedgerDetail: (orderId: number) => Promise<void>;
  actionRequest: LatestRequest;
}) {
  const { selectedOrder, setSelectedOrder, load, refreshCachedLedgerDetail, actionRequest } = params;
  const currentOperator = currentDevUser();
  const [cancelOrderTarget, setCancelOrderTarget] = useState<Order | null>(null);
  const [cancelInstallmentTarget, setCancelInstallmentTarget] = useState<NonNullable<Order["installment_cancel_target"]> | null>(null);
  const [cancelScope, setCancelScope] = useState<CancelFormScope>("ORDERCANC");
  const cancelWrite = useAsyncAction();
  const [cancelError, setCancelError] = useState<{ message: string; code?: string } | null>(null);
  const idempotency = useIdempotencyDraft();
  const cancelSubmitting = cancelWrite.pending;
  const [cancelPools, setCancelPools] = useState<Pool[]>([]);
  const [cancelEmployees, setCancelEmployees] = useState<Array<{ id: number; username: string; display_name: string; is_active: boolean }>>([]);
  const [cancelForm] = Form.useForm();

  const cancelableEventsForScope = (order: Order | null, scope: CancelFormScope) => {
    if (!order) return [];
    const event = latestPostedEvent(order.events ?? [], scope === "INVREFUND" ? "BUY" : "SELL");
    if (!event) return [];
    const remaining = event.cancellable_amount ?? "0.00";
    const zeroCommissionSale = order.order_type === "DG" && order.status === "COMPLETED"
      && order.account_id != null && event.event_type === "SELL";
    return compareMoney(remaining, "0") === 1 || zeroCommissionSale ? [{ event, remaining }] : [];
  };

  const loadingKey = useId();
  const opening = useRef<{ orderId: number; token: number } | null>(null);
  useEffect(() => () => {
    if (opening.current) appMessage.destroy(loadingKey);
  }, [loadingKey]);

  const openCancelTransaction = async (sourceOrder?: Order) => {
    const targetOrder = sourceOrder ?? selectedOrder;
    if (!targetOrder) return;
    const pending = opening.current;
    if (pending?.orderId === targetOrder.id && actionRequest.isCurrent(pending.token)) return;
    const request = actionRequest.start();
    opening.current = { orderId: targetOrder.id, token: request };
    appMessage.open({ key: loadingKey, type: "loading", content: `正在加载取消信息 · ${targetOrder.order_no}`, duration: 0 });
    setCancelError(null);
    try {
      const order = sourceOrder ? await ordersApi.get(sourceOrder.id) : selectedOrder;
      if (!order || !actionRequest.isCurrent(request)) return;
      if (order.installment_cancel_block_reason) {
        appMessage.error(order.installment_cancel_block_reason);
        return;
      }
      const target = order.installment_cancel_target;
      if ((target === undefined && (order.installment || order.installment_status))
        || (target != null && (target.order_id !== order.id || !Number.isSafeInteger(target.id) || target.id < 1
          || !target.inst_no || !isMoneyString(target.paid_amount)))) {
        appMessage.error("分期合约读取不完整，请重试");
        return;
      }
      if (target) {
        cancelForm.resetFields();
        cancelForm.setFieldsValue({ cancelled_on: today() });
        setCancelInstallmentTarget(target);
        setCancelOrderTarget(null);
      } else {
        // 取消弹窗依赖资金账户和操作人主数据；先准备完整上下文，再打开弹窗，
        // 避免用户在下拉尚未加载时确认导致无请求、无结果的"假提交"。
        const unsoldInventory = order.status === "ACTIVE" && ["HS", "TH"].includes(order.order_type) && order.account_id != null;
        const nextScope: CancelFormScope = unsoldInventory ? "INVREFUND" : "ORDERCANC";
        const first = cancelableEventsForScope(order, nextScope)[0];
        if (order.account_id == null && order.status === "COMPLETED") {
          const buy = latestPostedEvent(order.events ?? [], "BUY");
          if (!first || (buy && buy.id > first.event.id)) {
            appMessage.error("当前订单没有可退款的售出流水");
            return;
          }
        }
        const [poolList, employeeList] = await Promise.all([poolsApi.list(), employeesApi.list()]);
        if (!actionRequest.isCurrent(request)) return;
        const activeEmployees = activeEmployeeList(employeeList);
        setCancelPools(activePoolList(poolList));
        setCancelEmployees(activeEmployees);
        // 先在打开弹窗的加载阶段写入默认操作人，避免依赖 ResponsibleEmployeeSelect
        // 内部的 /auth/me 异步回填；提交动作必须始终携带显式员工 ID。
        const defaultEmployee = activeEmployees.find((employee) => employee.username === currentOperator)
          ?? (activeEmployees.length === 1 ? activeEmployees[0] : undefined);
        cancelForm.resetFields();
        cancelForm.setFieldsValue({
          cancelled_on: today(),
          offset_event_id: first?.event.id,
          [nextScope === "INVREFUND" ? "refund_amount" : "cancel_amount"]: first?.remaining,
          amount: first?.remaining ?? "0.00",
          pool_id: activePoolList(poolList).find(pool => pool.id === first?.event.pool_id)?.id,
          operator_user_ids: defaultEmployee ? [defaultEmployee.id] : undefined,
        });
        setCancelScope(nextScope);
        // 只从同一订单和账号补齐展示信息。未绑定库存的历史单以导入快照为准。
        const row = sourceOrder && order.id === sourceOrder.id && order.account_id === sourceOrder.account_id
          ? sourceOrder : undefined;
        const snapshot = order.account_id == null ? order.account_snapshot : null;
        setCancelOrderTarget({
          ...order,
          account_game_type: order.account_game_type ?? snapshot?.game_type ?? row?.account_game_type,
          account_game_type_label: order.account_game_type_label ?? snapshot?.game_type_label ?? row?.account_game_type_label,
          account_game_account: order.account_game_account ?? snapshot?.game_account ?? row?.account_game_account,
          cost_amount: order.cost_amount ?? row?.cost_amount,
        });
        setCancelInstallmentTarget(null);
      }
    } catch (error) {
      if (actionRequest.isCurrent(request)) appMessage.error(normalizeError(error).message);
    } finally {
      if (opening.current?.token === request) {
        opening.current = null;
        appMessage.destroy(loadingKey);
      }
    }
  };

  const closeCancelTransaction = () => {
    actionRequest.invalidate();
    setCancelError(null);
    setCancelOrderTarget(null);
    setCancelInstallmentTarget(null);
    setCancelScope("ORDERCANC");
    cancelForm.resetFields();
  };

  const submitCancelTransaction = async (values: { proof_images?: string[]; cancelled_on: string; reason: string; offset_event_id?: number; amount?: string; cancel_amount?: string; refund_amount?: string; refund_pool_id?: number; pool_id?: number; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) => {
    if (cancelWrite.isPending()) return;
    const installment = cancelInstallmentTarget;
    const order = cancelOrderTarget;
    if (!installment && !order) return;
    setCancelError(null);
    const formExtra = formExtraOrUndefined(values.form_extra);
    const session = actionRequest.current();
    const targetNo = order?.order_no ?? installment?.inst_no ?? "订单";
    const success = (text: string) => appMessage.success(actionRequest.isCurrent(session) ? text : `${targetNo}：${text}`);
    const complete = () => {
      if (actionRequest.isCurrent(session)) {
        closeCancelTransaction();
        setSelectedOrder(null);
      }
      const orderId = order?.id ?? installment?.order_id;
      void Promise.all([load(), orderId == null ? undefined : refreshCachedLedgerDetail(orderId)])
        .catch(() => appMessage.warning("交易已取消，但台账刷新失败，请手动刷新"));
    };
    await cancelWrite.run(async () => {
      try {
        if (installment) {
          if (!values.refund_amount) throw new Error("请填写实际退款金额");
          const { proof_images, refund_pool_id, ...refund } = values;
          const result = await installmentsApi.cancel(installment.id, { ...refund,
            ...(Number(values.refund_amount) > 0 ? { ...proofImagesPayload({ proof_images }), refund_pool_id } : {}), expected_revision: installment.revision, refund_amount: values.refund_amount, form_extra: formExtra }, idempotency.get(session).key, "ORDER");
          success(cancelRefundSuccess(result.refund_amount, result.account_status));
          complete();
        } else {
          if (!order) return;
          const reversible = cancelableEventsForScope(order, cancelScope);
          const selected = pickCancelableEvent(reversible, values.offset_event_id);
          if (cancelScope === "INVREFUND" && order.account_id != null) {
            const amount = values.amount ?? selected?.remaining ?? "0.00";
            const operatorUserIds = await resolveCancellationOperators(values.operator_user_ids, cancelEmployees, currentOperator, currentUser);
            if (!actionRequest.isCurrent(session)) return;
            const draft = idempotency.get(session);
            await ordersApi.inventoryOffsale(order.id, {
              amount,
              ...(Number(amount) > 0 ? proofImagesPayload(values) : {}),
              occurred_on: values.cancelled_on,
              unlisted_at: `${values.cancelled_on}T${dayjs(draft.startedAt).format("HH:mm")}`,
              ...(Number(amount) > 0 ? { pool_id: Number(values.pool_id), offset_event_id: selected?.event.id } : {}),
              operator_user_ids: operatorUserIds,
              reason: values.reason.trim(),
              form_extra: formExtra,
            }, draft.key);
            success("交易已取消，账号已退出库存");
            complete();
            return;
          }
          if (selected) {
            const resolved = resolveCancelAmount({ scope: cancelScope, values, remaining: selected.remaining });
            if (!resolved.ok) {
              if (actionRequest.isCurrent(session)) setCancelError({ message: resolved.error });
              else appMessage.error(`${targetNo}：${resolved.error}`);
              return;
            }
            const amount = resolved.amount;
            if (order.account_id == null && compareMoney(amount, "0") !== 1) {
              setCancelError({ message: "请输入大于 0 的退款金额" });
              return;
            }
            const operatorUserIds = await resolveCancellationOperators(values.operator_user_ids, cancelEmployees, currentOperator, currentUser);
            if (!actionRequest.isCurrent(session)) return;
            const result = await ordersApi.postEvent(order.id, {
              event_type: "CANCEL",
              finalize_sale_cancel: order.account_id != null && ["HS", "TH", "DG"].includes(order.order_type),
              amount,
              ...(Number(amount) > 0 ? proofImagesPayload(values) : {}),
              occurred_on: values.cancelled_on,
              offset_event_id: selected.event.id,
              pool_id: compareMoney(amount, "0") === 0 ? undefined : Number(values.pool_id),
              operator_user_ids: operatorUserIds,
              reason: values.reason,
              form_extra: formExtra,
            }, idempotency.get(session).key);
            success(order.account_id == null ? `退款已登记，已从所选账户退还客户 ¥${money(result.event.amount)}`
              : compareMoney(amount, "0") === 0 ? "取消售出成功，未发生退款，账号已回库" : cancelScope === "INVREFUND"
              ? `取消已登记：入账 ¥${money(result.event.amount)}，已进入公司钱包`
              : `取消已登记：退款 ¥${money(result.event.amount)}，已从所选账户退还客户`);
          } else {
            await ordersApi.cancel(order.id, { reason: values.reason, form_extra: formExtra });
            success("交易已取消，无已登记款项需要退款");
          }
          complete();
        }
      } catch (error) {
        const normalized = normalizeError(error);
        if (actionRequest.isCurrent(session)) setCancelError(normalized);
        else appMessage.error(`${targetNo}：${normalized.message}`);
      }
    });
  };

  const sharedCancellationEvent = cancelOrderTarget
    ? cancelableEventsForScope(cancelOrderTarget, cancelScope)[0]
    : undefined;
  const hasSharedCancellation = Boolean(sharedCancellationEvent || (cancelOrderTarget && cancelScope === "INVREFUND" && cancelOrderTarget.account_id != null));

  return {
    cancelEmployees,
    cancelError,
    cancelForm,
    cancelInstallmentTarget,
    cancelOrderTarget,
    cancelPools,
    cancelScope,
    cancelSubmitting,
    cancelableEventsForScope,
    closeCancelTransaction,
    openCancelTransaction,
    submitCancelTransaction,
    sharedCancellationEvent,
    hasSharedCancellation,
  };
}
