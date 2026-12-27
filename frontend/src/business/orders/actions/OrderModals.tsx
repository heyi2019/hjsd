import { H5ActionFooterContext } from "@/shared/ui";
import type { ComponentProps } from "react";
import { CashflowModal } from "../../../finance/cashflow/CashflowModal";
import { InventoryRebateModal } from "../../shared/rebate/RebateModal";
import { InventoryAccountSummary } from "../../shared/inventory/InventoryAccountSummary";
import { OrderProfileModal } from "../../shared/operations/profile-modal";
import { OrderPlatformOffsaleModal } from "../../shared/operations/offsale/offsale-modal";
import { type OrdersPageModalsController } from "../useOrdersPageController";
import { SharedCancellationDialog, CancelTransactionModal } from "./OrderCancellationModals";
import { AllocationModal } from "../../profit_allocation/OrderAllocationModal";
import { CreateBusinessModalWrapper, OrderAccountActionModals, refreshAccountOrder } from "./OrderActionModals";

type OrderModalsController =
  & ComponentProps<typeof SharedCancellationDialog>["controller"]
  & ComponentProps<typeof CancelTransactionModal>["controller"]
  & ComponentProps<typeof AllocationModal>["controller"]
  & ComponentProps<typeof OrderAccountActionModals>["controller"]
  & ComponentProps<typeof CreateBusinessModalWrapper>["controller"]
  & Pick<OrdersPageModalsController,
    "cashflowPools"
    | "cashflowTarget"
    | "cashflowUsers"
    | "closeCashflow"
    | "closeOrderOffsale"
    | "closeOrderProfile"
    | "closeOrderRebate"
    | "handleOrderOffsaleChanged"
    | "handleOrderSystemOffsale"
    | "load"
    | "loadLedgerDetail"
    | "orderOffsaleTarget"
    | "orderRebateTarget"
    | "profileTarget"
    | "refreshCachedLedgerDetail"
  >;

export function OrderModals({ controller, onNavigate, onAllocationExit }: { onAllocationExit?: () => void; controller: OrderModalsController; onNavigate?: (key: string) => void }) {
  return (
    <>
      <H5ActionFooterContext.Provider value>
        {/* 两个入口共用 cancelForm，隐藏的表单不能继续参与另一入口的校验。 */}
        {controller.hasSharedCancellation
          ? <SharedCancellationDialog controller={controller} />
          : <CancelTransactionModal controller={controller} />}
        <AllocationModal onExit={onAllocationExit} controller={controller} onNavigate={onNavigate} />
        <CashflowModal
          target={controller.cashflowTarget}
          summary={controller.cashflowTarget?.order ? <InventoryAccountSummary showYuan order={controller.cashflowTarget.order} /> : undefined}
          pools={controller.cashflowPools}
          users={controller.cashflowUsers}
          showOperator
          showDetails
          onClose={controller.closeCashflow}
          onCreated={async (target) => {
            await Promise.all([controller.load(), controller.refreshCachedLedgerDetail(target.orderId)]);
          }}
        />
        <OrderProfileModal
          target={controller.profileTarget}
          onClose={controller.closeOrderProfile}
          onSaved={(updated, target) => {
            const orderId = target.orderId ?? updated.source_order_id;
            if (orderId != null) {
              void controller.loadLedgerDetail({ id: orderId, account_id: updated.id }, true);
            }
            void controller.load();
          }}
          operationSource="订单台账"
        />
        <OrderPlatformOffsaleModal
          account={controller.orderOffsaleTarget?.account ?? null}
          records={controller.orderOffsaleTarget?.records ?? []}
          onClose={controller.closeOrderOffsale}
          onSystemOffsale={controller.handleOrderSystemOffsale}
          onChanged={controller.handleOrderOffsaleChanged}
        />
        <InventoryRebateModal
          account={controller.orderRebateTarget}
          onClose={controller.closeOrderRebate}
          onCreated={(account) => refreshAccountOrder(controller, account)}
        />
        <OrderAccountActionModals controller={controller} />
      </H5ActionFooterContext.Provider>
      <CreateBusinessModalWrapper controller={controller} />
    </>
  );
}
