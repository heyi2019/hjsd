import { DownOutlined } from "@ant-design/icons";
import { orderActionIcons } from "@/business/shared/operations/orderActionIcons";
import { prepareLedgerForm } from "@/business/shared/ledgerForms";
import { Dropdown } from "antd";
import type { Dispatch, SetStateAction } from "react";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import { PermissionButton } from "@/shared/ui";
import { canSellInventory } from "@/shared/lib/inventory/inventoryPermissions";
import { isEditableAccountType } from "@/business/shared/inventory/inventory-logic";
import { H5ActionMenu, type H5Action } from "@h5/shared/ui/H5Actions";
import { authorizedOrderOperationItems, orderOperationMenuItems } from "@/business/shared/operations/menu";
import { inventoryRowKey, type InventoryActionKey, type InventoryOrderRow } from "../types";
import "./InventoryRowActions.css";

export type InventoryActionContext = {
  editTriggerId?: (key: string) => string | undefined;
  mobile: boolean;
  editingAccount: Account | null;
  executionDetails: Record<number, AccountExecutionDetail>;
  loadExecution: (row: Account, force?: boolean) => Promise<void>;
  setSaleTarget: (account: Account) => void;
  setConsignmentTarget: Dispatch<SetStateAction<Account | null>>;
  setRebateTarget: Dispatch<SetStateAction<Account | null>>;
  openCashflow: (account: Account) => Promise<void>;
  openPlatformOffsale: (account: Account) => Promise<void>;
  openEditor: (account: Account, orderId?: number) => Promise<void>;
  handleInventoryAction: (key: InventoryActionKey, row: Account) => void;
};

function actionButton(action: H5Action, orderType: string, id?: string) {
  const icon = action.key === "sale" || action.key === "edit" ? action.icon : undefined;
  const prepare = () => { if (!action.disabled) prepareLedgerForm(action.key, orderType); };
  return <PermissionButton id={id} key={action.key} permission={action.permission} type="text" size="small"
    className={`inventory-action inventory-action--${action.key}`} icon={icon}
    aria-label={action.label} disabled={action.disabled} danger={action.danger}
    onMouseEnter={prepare} onFocus={prepare}
    onClick={(event) => { event.stopPropagation(); action.run(); }}>
    {action.label}
  </PermissionButton>;
}

export function renderInventoryRowActions(row: InventoryOrderRow, context: InventoryActionContext, can: (permission: string) => boolean) {
  const { account } = row;
  const canReadOrder = can("order.read");
  const sale: H5Action[] = canSellInventory(can) ? [{
    key: "sale", icon: orderActionIcons.sale, label: "售出", permission: "order.sale",
    disabled: row.account_status !== "WAITING", run: () => context.setSaleTarget(account),
  }] : [];

  // 描述可用库存行资料直接编辑，其余运营动作需先读取订单详情。
  const operations = authorizedOrderOperationItems(orderOperationMenuItems({ row: account, detail: context.executionDetails[account.id] }), can)
    .filter(item => canReadOrder || item.key === "description");
  const handlers = {
    consignment: () => context.setConsignmentTarget(account),
    offsale: () => void context.openPlatformOffsale(account),
    description: () => context.handleInventoryAction("description", account),
    images: () => context.handleInventoryAction("images", account),
  };
  const operationActions: H5Action[] = operations.map(({ key, label }) => ({
    key, label, icon: orderActionIcons[key], permission: "order.event.post", run: handlers[key],
  }));
  const otherActions: H5Action[] = [];
  if (canReadOrder && can("order.event.post")) {
    otherActions.push(
      { key: "rebate", icon: orderActionIcons.rebate, label: "返点", permission: "order.event.post", run: () => context.setRebateTarget(account) },
      { key: "cashflow", icon: orderActionIcons.cashflow, label: "资金收支", permission: "order.event.post", run: () => void context.openCashflow(account) },
    );
  }
  if (isEditableAccountType(row.inventory_type)) {
    if (canReadOrder && can("order.update")) otherActions.push({
      key: "edit", icon: orderActionIcons.edit, label: "编辑", permission: "order.update", disabled: context.editingAccount !== null,
      run: () => void context.openEditor(account, row.id),
    });
    if (can("inventory.cancel") && can("order.event.post") && row.order_type !== "DG") otherActions.push({
      key: "void", icon: orderActionIcons.refund, label: "取消", permission: "inventory.cancel", danger: true,
      disabled: account.status === "SOLD" || account.status === "VOID", run: () => context.handleInventoryAction("void", account),
    });
  }

  if (!sale.length && !operationActions.length && !otherActions.length) return null;
  const refreshOperations = () => { if (canReadOrder && operations.length) void context.loadExecution(account, true); };
  if (context.mobile) {
    return <H5ActionMenu actions={[...sale, ...operationActions, ...otherActions]} onOpen={() => {
      refreshOperations();
      for (const action of [...sale, ...otherActions]) {
        if (!action.disabled && can(action.permission)) prepareLedgerForm(action.key, row.order_type);
      }
    }} />;
  }
  const menu = operationActions.length ? <Dropdown
    trigger={["click"]} placement="bottomLeft"
    onOpenChange={(open) => { if (open) refreshOperations(); }}
    menu={{
      className: "inventory-operation-menu",
      items: operationActions.map(({ key, label, icon, run }) => ({ key, label, icon, onClick: run })),
      onClick: ({ domEvent }) => domEvent.stopPropagation(),
    }}
  >
    <PermissionButton permission="order.event.post" type="text" size="small" className="inventory-action inventory-action--menu"
      aria-label="运营" aria-haspopup="menu"
      onClick={(event) => event.stopPropagation()}>
      运营 <DownOutlined aria-hidden />
    </PermissionButton>
  </Dropdown> : null;
  return <div className="inventory-row-actions">
    {sale.map(action => actionButton(action, row.order_type))}
    {menu}
    {otherActions.map(action => actionButton(action, row.order_type, action.key === "edit" ? context.editTriggerId?.(inventoryRowKey(row.id, account.id)) : undefined))}
  </div>;
}
