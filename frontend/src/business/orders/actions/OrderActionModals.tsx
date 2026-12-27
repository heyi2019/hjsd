import { lazyForm } from "../../../shared/ui/LazyForm";
import { OrderConsignmentModal } from "../../shared/operations/OrderConsignmentModal";
import { ConsignmentSaleModal, PickupSaleModal, RecoverySaleModal } from "../../shared/sale/SaleModal";
import { type OrdersPageModalsController } from "../useOrdersPageController";

const CreateBusinessModal = lazyForm(() => import("../../shared/order-create/CreateBusinessModal")
  .then(({ CreateBusinessModal }) => CreateBusinessModal));

type CreateBusinessModalWrapperController = Pick<OrdersPageModalsController,
  "activeTab"
  | "createType"
  | "load"
  | "setCreateType"
  | "setInventoryRefreshKey"
>;

export function CreateBusinessModalWrapper({ controller }: { controller: CreateBusinessModalWrapperController }) {
  const {
    createType,
    activeTab,
    load,
    setCreateType,
    setInventoryRefreshKey,
  } = controller;
  if (!createType) return null;
  return (
    <CreateBusinessModal
      open
      onClose={() => setCreateType(undefined)}
      onCreated={async () => {
        setInventoryRefreshKey((key) => key + 1);
        if (activeTab !== "ledger") return;
        await load();
      }}
      initialOrderType={createType}
    />
  );
}

type OrderAccountActionModalsController = Pick<OrdersPageModalsController,
  "closeOrderConsignment"
  | "closeOrderSale"
  | "load"
  | "orderConsignmentTarget"
  | "orderSaleTarget"
  | "refreshCachedLedgerDetail"
>;

export async function refreshAccountOrder(
  controller: Pick<OrdersPageModalsController, "load" | "refreshCachedLedgerDetail">,
  account: { id: number; source_order_id?: number | null },
) {
  await Promise.all([
    controller.load(),
    account.source_order_id == null ? undefined : controller.refreshCachedLedgerDetail(account.source_order_id, account.id),
  ]);
}

export function OrderAccountActionModals({ controller }: { controller: OrderAccountActionModalsController }) {
  const sale = controller.orderSaleTarget;
  const saleCommon = {
    account: sale,
    onClose: controller.closeOrderSale,
    onCreated: (account: NonNullable<typeof sale>) => refreshAccountOrder(controller, account),
  };
  const consignment = controller.orderConsignmentTarget;
  return (
    <>
      {sale?.inventory_type === "CONSIGNMENT"
        ? <ConsignmentSaleModal {...saleCommon} />
        : sale?.inventory_type === "PICKUP"
          ? <PickupSaleModal {...saleCommon} />
          : <RecoverySaleModal {...saleCommon} />}
      <OrderConsignmentModal
        account={consignment?.detail.account ?? null}
        initialDetail={consignment?.detail}
        orderId={consignment?.orderId}
        onClose={controller.closeOrderConsignment}
        onCreated={async (account, orderId) => {
          await Promise.all([controller.load(), controller.refreshCachedLedgerDetail(orderId, account.id)]);
        }}
      />
    </>
  );
}
