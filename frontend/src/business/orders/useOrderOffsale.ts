import { useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import type { Account } from "../../shared/api/types/accounts";
import type { Order } from "../../shared/api/types/orders";
import type { LatestRequest } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import { consignmentListings, type ConsignmentListing } from "../shared/operations/consignment-logic";

export function useOrderOffsale(
  load: () => Promise<void> | void,
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>,
  actionRequest: LatestRequest,
) {
  const [orderOffsaleTarget, setOrderOffsaleTarget] = useState<{ account: Account; records: ConsignmentListing[]; orderId: number } | null>(null);
  const closeOrderOffsale = () => { actionRequest.invalidate(); setOrderOffsaleTarget(null); };
  const openOrderOffsale = async (sourceOrder: Order) => {
    const request = actionRequest.start();
    try {
      if (!sourceOrder.account_id) {
        appMessage.warning("该订单未关联库存账号，无法下架");
        return;
      }
      const detail = await ordersApi.executionDetail(sourceOrder.id);
      if (!actionRequest.isCurrent(request)) return;
      const records = consignmentListings(detail.orders);
      if (!records.length && detail.account.inventory_type !== "CONSIGNMENT") {
        appMessage.warning("当前账号没有仍在平台上的寄售记录");
        return;
      }
      setOrderOffsaleTarget({ account: detail.account, records, orderId: sourceOrder.id });
    } catch (error) {
      if (actionRequest.isCurrent(request)) appMessage.error(normalizeError(error).message);
    }
  };

  const refreshOffsale = async (target: typeof orderOffsaleTarget) => {
    await Promise.all([
      load(),
      target ? loadLedgerDetail({ id: target.orderId, account_id: target.account.id }, true) : undefined,
    ]);
  };

  const handleOrderSystemOffsale = async (payload: { reason: string; unlisted_at: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown>; idempotencyKey: string }) => {
    const target = orderOffsaleTarget;
    if (!target) return;
    try {
      await ordersApi.inventoryOffsale(target.account.source_order_id ?? target.orderId, {
        reason: payload.reason,
        operator_user_ids: payload.operator_user_ids,
        occurred_on: payload.unlisted_at.slice(0, 10),
        unlisted_at: payload.unlisted_at,
        form_extra: payload.form_extra,
      }, payload.idempotencyKey);
      appMessage.success("寄售记录已下架，账号已出库");
      void refreshOffsale(target).catch(() => appMessage.warning("已出库，但刷新失败，请手动刷新"));
    } catch (error) {
      appMessage.error(normalizeError(error).message);
      throw error;
    }
  };

  const handleOrderOffsaleChanged = async () => {
    await refreshOffsale(orderOffsaleTarget);
  };

  return { orderOffsaleTarget, closeOrderOffsale, openOrderOffsale, handleOrderSystemOffsale, handleOrderOffsaleChanged };
}
