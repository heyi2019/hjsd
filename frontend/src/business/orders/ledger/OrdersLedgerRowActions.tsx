import { Dropdown, Space } from "antd";
import type { Order } from "../../../shared/api/types/orders";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import { PermissionButton } from "../../../shared/ui";
import { inventoryTypeOfOrder } from "../../inventory/InventoryPanel/types";
import { canSellInventory } from "../../shared/inventory/inventory-logic";
import { MobileOrderActions, type OrderRowAction } from "@h5/business/shared/MobileOrderActions";
import { authorizedOrderOperationItems, orderOperationMenuItems } from "../../shared/operations/menu";

export type LedgerActionContext = {
  ledgerDetails: Record<number, AccountExecutionDetail>;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
  openLedgerEditor: (order: Order) => void;
  openAllocations: (order: Order) => void;
  openRefund: (order: Order) => void;
  openOrderProfile: (order: Order, mode: "description" | "images") => void;
  openOrderRebate: (order: Order) => void;
  openOrderSale: (order: Order) => void;
  openOrderConsignment: (order: Order) => void;
  openCancelTransaction: (order: Order) => void;
  openOrderOffsale: (order: Order) => void;
};

function actionButton({ key, label, permission, disabled, title, danger, run }: OrderRowAction) {
  return <PermissionButton key={key} permission={permission} type="link" size="small" disabled={disabled} title={title} danger={danger}
    onClick={(event) => { event.stopPropagation(); run(); }}>{label}</PermissionButton>;
}

export function renderLedgerRowActions(order: Order, context: LedgerActionContext, can: (permission: string) => boolean, mobile: boolean) {
  const hasAccount = order.account_id != null;
  const acceptsEvents = ["ACTIVE", "INSTALLMENT", "COMPLETED"].includes(order.status);
  const cancelledConsignmentStock = hasAccount && order.order_type === "DG" && order.status === "CANCELLED" && order.account_status === "WAITING";
  const canOperate = hasAccount && (order.status !== "CANCELLED" || cancelledConsignmentStock);
  const systemOffsale = order.order_type === "DG" && (order.status === "ACTIVE" || cancelledConsignmentStock) && order.account_status === "WAITING";
  const financeFirst = order.status === "COMPLETED" || order.status === "INSTALLMENT";
  const hasInstallment = order.status === "INSTALLMENT" || Boolean(order.installment_status && order.installment_status !== "CANCELLED");

  const sale: OrderRowAction[] = canSellInventory(can) ? [{
    key: "sale", label: "售出", permission: "order.create",
    disabled: !hasAccount || !acceptsEvents || order.account_status !== "WAITING" || (mobile && hasInstallment),
    run: () => context.openOrderSale(order),
  }] : [];
  const operationItems = (mobile && (!canOperate || order.account_status === "VOID") ? [] : authorizedOrderOperationItems(
    orderOperationMenuItems({
      row: { status: canOperate ? order.account_status ?? "VOID" : "VOID", inventory_type: canOperate ? inventoryTypeOfOrder(order) : null },
      detail: order.account_id != null ? context.ledgerDetails[order.account_id] : undefined,
    }, { allowProfileAfterSold: canOperate }), can,
  )).filter((item) => !cancelledConsignmentStock || item.key === "offsale");
  const handlers = {
    consignment: () => context.openOrderConsignment(order),
    offsale: () => context.openOrderOffsale(order),
    description: () => context.openOrderProfile(order, "description"),
    images: () => context.openOrderProfile(order, "images"),
  };
  const operations: OrderRowAction[] = operationItems.map(({ key, label }) => ({
    key, label, permission: "order.event.post", run: handlers[key],
  }));
  const rebate: OrderRowAction = {
    key: "rebate", label: "返点", permission: "order.event.post", disabled: !hasAccount || (mobile && !acceptsEvents),
    run: () => context.openOrderRebate(order),
  };
  const finance: OrderRowAction[] = [
    { key: "cashflow", label: "资金收支", permission: "order.event.post", disabled: !acceptsEvents, run: () => context.openRefund(order) },
    { key: "allocation", label: "分润配置", permission: "order.event.post", disabled: !order.profit_allocation_allowed,
      title: order.profit_allocation_allowed ? undefined : order.profit_allocation_block_reason ?? "当前订单暂不可配置分润",
      run: () => context.openAllocations(order) },
  ];
  const last: OrderRowAction[] = [];
  if (hasAccount || (!mobile && ["ACTIVE", "INSTALLMENT"].includes(order.status))) last.push({
    key: "edit", label: "编辑", permission: "order.update", title: hasAccount ? undefined : "未关联库存账号，无法编辑账号资料",
    run: () => context.openLedgerEditor(order),
  });
  if (!systemOffsale) last.push({
    key: "cancel", label: "取消", permission: "order.event.post", danger: true, disabled: !acceptsEvents,
    run: () => context.openCancelTransaction(order),
  });

  // 下架取当前寄售记录，打开菜单时重新读取。
  const refreshOperations = () => {
    if (operations.length && hasAccount) void context.loadLedgerDetail(order, true);
  };
  if (mobile) {
    const actions = financeFirst
      ? [...finance, ...sale, rebate, ...operations, ...last]
      : [...sale, ...operations, rebate, ...finance, ...last];
    return <MobileOrderActions actions={actions.filter((action) => !action.disabled)} onOpen={refreshOperations} />;
  }

  return <Space size={4} className="orders-ledger-actions">
    {sale.map(actionButton)}
    {operations.length > 0 && <Dropdown trigger={["click"]} placement="bottomLeft"
      onOpenChange={(open) => { if (open) refreshOperations(); }}
      menu={{ className: "orders-ledger-operation-menu", items: operations.map(({ key, label, run }) => ({ key, label, onClick: run })),
        onClick: ({ domEvent }) => domEvent.stopPropagation() }}>
      <PermissionButton permission="order.event.post" type="link" size="small" aria-label="运营"
        onClick={(event) => event.stopPropagation()}>运营</PermissionButton>
    </Dropdown>}
    {[rebate, ...finance, ...last].map(actionButton)}
  </Space>;
}
