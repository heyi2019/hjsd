import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { activeEmployeeList, activePoolList } from "@/shared/lib/referenceOptions";
import { useRef, useState } from "react";
import { normalizeError } from "../../../shared/api/client";
import type { CashflowTarget } from "../../../finance/cashflow/types";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { employeesApi } from "../../../shared/api/org.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Account } from "../../../shared/api/types/accounts";
import type { Pool } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import type { Order } from "../../../shared/api/types/orders";
import { appMessage } from "../../../shared/ui/appFeedback";
import type { LatestRequest } from "../../../shared/hooks/useLatestRequest";
import type { OrderProfileTarget } from "../../shared/operations/profile-modal";
import { useProfitAllocation } from "../../profit_allocation/useProfitAllocation";
import { preloadSaleFields } from "../../shared/sale/SaleEntry";
import { useOrderOffsale } from "./useOrderOffsale";
import { assertExecutionAccount } from "../../shared/order_detail/execution-account";

type AccountReadMode = "sale" | "preview" | "originals" | "consignment";

/** 由主 controller 注入的跨域共享枢纽；子 hook 不自行持有这些状态。 */
interface OrderActionModalsDeps {
  selectedOrder: Order | null;
  load: () => Promise<void> | void;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
  actionRequest: LatestRequest;
}

/**
 * 订单台账的动作弹窗域：资金收支 / 分润配置 / 交付 / 下架 / 账号动作。
 */
export function useOrderActionModals({
  selectedOrder,
  load,
  loadLedgerDetail,
  actionRequest,
}: OrderActionModalsDeps) {
  const mobile = useH5Viewport();
  const [orderRebateTarget, setOrderRebateTarget] = useState<Account | null>(null);
  const orderSaleRef = useRef<((account: Account) => void) | null>(null);
  const [orderConsignmentTarget, setOrderConsignmentTarget] = useState<{ detail: AccountExecutionDetail; orderId: number } | null>(null);
  const [cashflowTarget, setCashflowTarget] = useState<CashflowTarget | null>(null);
  const [cashflowPools, setCashflowPools] = useState<Pool[]>([]);
  const [cashflowUsers, setCashflowUsers] = useState<EmployeeOption[]>([]);
  const [profileTarget, setProfileTarget] = useState<OrderProfileTarget | null>(null);
  const allocation = useProfitAllocation(selectedOrder, actionRequest);

  const openRefund = async (sourceOrder?: Order) => {
    const request = actionRequest.start();
    try {
      const target = sourceOrder ?? selectedOrder;
      if (!target) return;
      const [order, employeeList, poolList] = await Promise.all([
        sourceOrder ? ordersApi.get(target.id) : Promise.resolve(target),
        employeesApi.list(),
        poolsApi.list({ activeOnly: true }),
      ]);
      if (!actionRequest.isCurrent(request)) return;
      const activeEmployees = activeEmployeeList(employeeList);
      setCashflowUsers(activeEmployees);
      const activePools = activePoolList(poolList);
      // 资金收支必须指认资金账户：带上可用池并默认选中第一个，用户仍可改。
      setCashflowPools(activePools);
      setCashflowTarget({
        orderId: order.id,
        orderNo: order.order_no,
        order: { ...target, ...order },
      });
    } catch (error) {
      if (actionRequest.isCurrent(request)) appMessage.error(normalizeError(error).message);
    }
  };
  const closeCashflow = () => {
    actionRequest.invalidate();
    setCashflowTarget(null);
  };

  const loadOrderAccount = async (sourceOrder: Order, mode: AccountReadMode) => {
    if (!sourceOrder.account_id) {
      appMessage.warning("该订单未关联库存账号，无法执行账号动作");
      return null;
    }
    // 售出只需账号摘要，复用详情预览。作图必须读取原图。
    if (mode === "sale") preloadSaleFields(sourceOrder.order_type);
    const preview = mode === "sale" || (mobile && mode !== "originals");
    const options = { ...(preview && { imagePreviews: true }), ...(mode === "consignment" && { fresh: true }) };
    const detail = preview || mode === "consignment"
      ? await ordersApi.executionDetail(sourceOrder.id, options)
      : await ordersApi.executionDetail(sourceOrder.id);
    assertExecutionAccount(detail, sourceOrder.account_id, "订单");
    return detail;
  };

  const openAccountAction = async (sourceOrder: Order, open: (detail: AccountExecutionDetail) => void, mode: AccountReadMode = "preview") => {
    const request = actionRequest.start();
    try {
      const detail = await loadOrderAccount(sourceOrder, mode);
      if (detail && actionRequest.isCurrent(request)) open(detail);
    } catch (error) {
      if (actionRequest.isCurrent(request)) appMessage.error(normalizeError(error).message);
    }
  };

  const openOrderRebate = (sourceOrder: Order) => openAccountAction(sourceOrder, ({ account }) => setOrderRebateTarget(account));
  const openOrderSale = (sourceOrder: Order) => openAccountAction(sourceOrder, ({ account }) => orderSaleRef.current?.(account), "sale");

  const openOrderConsignment = (sourceOrder: Order) => openAccountAction(
    sourceOrder, (detail) => setOrderConsignmentTarget({ detail, orderId: sourceOrder.id }), "consignment",
  );

  const closeOrderSale = actionRequest.invalidate;
  const closeOrderConsignment = () => { actionRequest.invalidate(); setOrderConsignmentTarget(null); };
  const closeOrderRebate = () => { actionRequest.invalidate(); setOrderRebateTarget(null); };
  const closeOrderProfile = () => { actionRequest.invalidate(); setProfileTarget(null); };

  const openOrderProfile = (sourceOrder: Order, mode: "description" | "images") => openAccountAction(
    sourceOrder, ({ account }) => setProfileTarget({ account, mode, orderId: sourceOrder.id }), mode === "images" ? "originals" : "preview",
  );

  const offsale = useOrderOffsale(load, loadLedgerDetail, actionRequest);

  return {
    ...allocation,
    ...offsale,
    cashflowPools,
    cashflowTarget,
    cashflowUsers,
    closeCashflow,
    openOrderConsignment,
    openOrderRebate,
    openOrderSale,
    openRefund,
    orderConsignmentTarget,
    closeOrderConsignment,
    orderRebateTarget,
    closeOrderRebate,
    orderSaleRef,
    closeOrderSale,
    profileTarget,
    closeOrderProfile,
    openOrderProfile,
  };
}
