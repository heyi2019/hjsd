import { DownOutlined, RightOutlined, SettingOutlined } from "@ant-design/icons";
import { orderActionIcons } from "@/business/shared/operations/orderActionIcons";
import { prepareLedgerForm } from "@/business/shared/ledgerForms";
import { Dropdown, type MenuProps } from "antd";
import type { Order } from "@/shared/api/types/orders";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { PermissionButton } from "@/shared/ui";
import { inventoryTypeOfOrder } from "@/business/shared/inventory/inventory-logic";
import { canSellInventory, canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { H5ActionMenu, type H5Action } from "@h5/shared/ui/H5Actions";
import { authorizedOrderOperationItems, orderOperationMenuItems } from "@/business/shared/operations/menu";

export type LedgerActionContext = {
  editTriggerId?: (key: string) => string | undefined;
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

function menuItem({ key, label, icon, title, disabled, danger, run }: H5Action) {
  return { key, label, icon, title, disabled, danger, onClick: run };
}

function saleAvailable(order: Order) {
  return order.account_id != null && ["ACTIVE", "INSTALLMENT", "COMPLETED"].includes(order.status)
    && order.account_status === "WAITING";
}

export function hasLedgerPrimary(order: Order, can: (permission: string) => boolean) {
  return (canSellInventory(can) && saleAvailable(order))
    || (canViewOrderAllocation(can) && Boolean(order.profit_allocation_allowed));
}

export function renderLedgerRowActions(order: Order, context: LedgerActionContext, can: (permission: string) => boolean, mobile: boolean) {
  const hasAccount = order.account_id != null;
  const acceptsEvents = ["ACTIVE", "INSTALLMENT", "COMPLETED"].includes(order.status);
  const cancelledConsignmentStock = hasAccount && order.order_type === "DG" && order.status === "CANCELLED" && order.account_status === "WAITING";
  const canOperate = hasAccount && (order.status !== "CANCELLED" || cancelledConsignmentStock);
  const systemOffsale = order.order_type === "DG" && (order.status === "ACTIVE" || cancelledConsignmentStock) && order.account_status === "WAITING";
  const financeFirst = order.status === "COMPLETED" || order.status === "INSTALLMENT";
  const hasInstallment = order.status === "INSTALLMENT" || Boolean(order.installment_status && order.installment_status !== "CANCELLED");

  const sale: H5Action[] = canSellInventory(can) ? [{
    key: "sale", icon: orderActionIcons.sale, label: "售出", permission: "order.sale",
    disabled: !saleAvailable(order),
    run: () => context.openOrderSale(order),
  }] : [];
  const operationItems = (!canOperate || order.account_status === "VOID" ? [] : authorizedOrderOperationItems(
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
  const operations: H5Action[] = operationItems.map(({ key, label }) => ({
    key, label, icon: orderActionIcons[key], permission: "order.event.post", run: handlers[key],
  }));
  const rebate: H5Action = {
    key: "rebate", icon: orderActionIcons.rebate, label: "返点", permission: "order.event.post", disabled: !hasAccount,
    run: () => context.openOrderRebate(order),
  };
  const finance: H5Action[] = [
    { key: "cashflow", icon: orderActionIcons.cashflow, label: "资金收支", permission: "order.event.post", disabled: !acceptsEvents, run: () => context.openRefund(order) },
  ];
  if (canViewOrderAllocation(can)) finance.push({
    key: "allocation", icon: orderActionIcons.allocation, label: can("order.allocation.manage") ? "分润配置" : "查看分润", permission: "order.allocation.read",
    disabled: !order.profit_allocation_allowed,
    title: order.profit_allocation_allowed ? undefined : order.profit_allocation_block_reason ?? "当前订单暂不可配置分润",
    run: () => context.openAllocations(order),
  });
  const last: H5Action[] = [];
  if (hasAccount) last.push({
    key: "edit", icon: orderActionIcons.edit, label: "编辑", permission: "order.update",
    run: () => context.openLedgerEditor(order),
  });
  const needsInventoryRefund = hasAccount && order.account_status === "WAITING" && !hasInstallment;
  let cancelLabel = "查看取消选项";
  if (hasInstallment) cancelLabel = "终止分期";
  else if (needsInventoryRefund && order.status === "ACTIVE" && ["HS", "TH"].includes(order.order_type)) cancelLabel = "取消入库";
  else if (!hasAccount && order.status === "COMPLETED") cancelLabel = "登记退款";
  else if (order.status === "COMPLETED" && order.account_status === "SOLD") cancelLabel = "取消售出";
  if (!systemOffsale && can(hasInstallment ? "installment.cancel" : needsInventoryRefund ? "inventory.cancel" : "order.cancel")) last.push({
    key: "cancel", label: cancelLabel,
    icon: hasInstallment ? orderActionIcons.cancel : orderActionIcons.refund,
    permission: hasInstallment && !can("order.event.post") ? "finance.order.event.post" : "order.event.post",
    danger: true, disabled: !acceptsEvents || Boolean(order.installment_cancel_block_reason),
    run: () => context.openCancelTransaction(order),
  });

  // 下架取当前寄售记录，打开菜单时重新读取。
  const refreshOperations = () => {
    if (operations.length && hasAccount) void context.loadLedgerDetail(order, true);
  };
  const prepare = (action: H5Action) => {
    if (!action.disabled && can(action.permission)) prepareLedgerForm(action.key, order.order_type);
  };
  if (mobile) {
    const actions = financeFirst
      ? [...finance, ...sale, rebate, ...operations, ...last]
      : [...sale, ...operations, rebate, ...finance, ...last];
    return <H5ActionMenu actions={actions.filter((action) => !action.disabled)} onOpen={() => {
      refreshOperations();
      actions.forEach(prepare);
    }} />;
  }

  const allowed = (action: H5Action) => can(action.permission);
  const allocation = finance.find((action) => action.key === "allocation");
  const primary = (financeFirst ? [allocation, ...sale] : [...sale, allocation])
    .find((action) => action && !action.disabled && allowed(action));
  const secondary = [...sale, rebate, ...finance, ...last].filter((action) => action !== primary && allowed(action));
  const items: MenuProps["items"] = [];
  if (operations.length) items.push({
    key: "operations", label: "运营", icon: <SettingOutlined aria-hidden />,
    popupClassName: "ledger-operations-popup", children: operations.map(menuItem),
  });
  for (const action of secondary) {
    if (action.danger && items.length) items.push({ type: "divider" });
    items.push(menuItem(action));
  }
  if (!primary && !operations.length && !secondary.some(action => !action.disabled)) return null;
  return (
    <div className="orders-ledger-actions" onClick={(event) => event.stopPropagation()}>
      {primary && <PermissionButton permission={primary.permission} type="text" size="small"
        className="ledger-main-action" aria-label={primary.label}
        onMouseEnter={() => prepare(primary)} onFocus={() => prepare(primary)}
        icon={primary.icon}
        onClick={primary.run}>{primary.label}</PermissionButton>}
      {items.length > 0 && <Dropdown trigger={["click"]} placement="bottomRight" destroyOnHidden
        onOpenChange={open => { if (open) secondary.forEach(prepare); }}
        menu={{
          className: "orders-ledger-operation-menu", items, triggerSubMenuAction: "click",
          expandIcon: <RightOutlined aria-hidden />,
          onOpenChange: (keys) => { if (keys.includes("operations")) refreshOperations(); },
          onClick: ({ domEvent }) => domEvent.stopPropagation(),
        }}
      >
        <button id={context.editTriggerId?.(String(order.id))} type="button" className="ledger-more-action" aria-haspopup="menu">更多<DownOutlined aria-hidden /></button>
      </Dropdown>}
    </div>
  );
}
