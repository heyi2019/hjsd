import { normalizeError } from "../../../shared/api/client";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import type { Order } from "../../../shared/api/types/orders";
import type { LatestRequest } from "../../../shared/hooks/useLatestRequest";
import { appMessage } from "../../../shared/ui/appFeedback";
import { useOffsaleTarget, submitSystemOffsale } from "../../shared/operations/offsale/useOffsaleTarget";
import type { SystemOffsaleInput } from "../../shared/operations/offsale/system-offsale";
import { assertExecutionAccount } from "../../shared/order_detail/execution-account";

export function useOrderOffsale(
  load: () => Promise<void> | void,
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>,
  actionRequest: LatestRequest,
) {
  const { target: orderOffsaleTarget, prepare, close: closeOrderOffsale } = useOffsaleTarget(actionRequest);
  const openOrderOffsale = async (sourceOrder: Order) => {
    const request = actionRequest.start();
    try {
      if (!sourceOrder.account_id) {
        appMessage.warning("该订单未关联库存账号，无法下架");
        return;
      }
      const detail = await ordersApi.executionDetail(sourceOrder.id, { action: "offsale", fresh: true });
      if (!actionRequest.isCurrent(request)) return;
      if (!detail.account) throw new Error("订单未关联库存账号");
      assertExecutionAccount({ account: detail.account }, sourceOrder.account_id, "订单");
      prepare(detail.account, detail.orders, sourceOrder.id);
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

  const handleOrderSystemOffsale = (payload: SystemOffsaleInput) =>
    submitSystemOffsale(orderOffsaleTarget, payload, refreshOffsale);

  const handleOrderOffsaleChanged = async () => {
    await refreshOffsale(orderOffsaleTarget);
  };

  return { orderOffsaleTarget, closeOrderOffsale, openOrderOffsale, handleOrderSystemOffsale, handleOrderOffsaleChanged };
}
