import { Dropdown, Space } from "antd";
import type { Dispatch, SetStateAction } from "react";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { Permission } from "../../../shared/state/session";
import { PermissionButton } from "../../../shared/ui";
import { canSellInventory, isEditableAccountType } from "../../shared/inventory/inventory-logic";
import { authorizedOrderOperationItems } from "../../shared/operations/menu";
import { operationMenuItems, type InventoryActionKey } from "./helpers";
import type { InventoryOrderRow } from "./types";

export type InventoryActionContext = {
  mobile: boolean;
  editingAccount: Account | null;
  executionDetails: Record<number, AccountExecutionDetail>;
  loadExecution: (row: Account, force?: boolean) => Promise<void>;
  setSaleTarget: Dispatch<SetStateAction<Account | null>>;
  setConsignmentTarget: Dispatch<SetStateAction<Account | null>>;
  setRebateTarget: Dispatch<SetStateAction<Account | null>>;
  openCashflow: (account: Account) => Promise<void>;
  openPlatformOffsale: (account: Account) => Promise<void>;
  openEditor: (account: Account, orderId?: number) => Promise<void>;
  handleInventoryAction: (key: InventoryActionKey, row: Account) => void;
};

type RowAction = {
  key: string;
  label: string;
  permission: Permission;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
};

function actionButton(action: RowAction) {
  return <PermissionButton key={action.key} permission={action.permission} type="link" size="small"
    aria-label={action.label} disabled={action.disabled} danger={action.danger}
    onClick={(event) => { event.stopPropagation(); action.run(); }}>
    {action.label}
  </PermissionButton>;
}

export function renderInventoryRowActions(row: InventoryOrderRow, context: InventoryActionContext, can: (permission: string) => boolean) {
  const { account } = row;
  const sale: RowAction[] = canSellInventory(can) ? [{
    key: "sale", label: "售出", permission: "order.create",
    disabled: row.account_status !== "WAITING", run: () => context.setSaleTarget(account),
  }] : [];

  const operations = authorizedOrderOperationItems(operationMenuItems(row, context.executionDetails[account.id]), can);
  const handlers = {
    consignment: () => context.setConsignmentTarget(account),
    offsale: () => void context.openPlatformOffsale(account),
    description: () => context.handleInventoryAction("description", account),
    images: () => context.handleInventoryAction("images", account),
  };
  const operationActions: RowAction[] = operations.map(({ key, label }) => ({
    key, label, permission: "order.event.post", run: handlers[key],
  }));
  const otherActions: RowAction[] = [];
  if (can("order.event.post")) {
    otherActions.push(
      { key: "rebate", label: "返点", permission: "order.event.post", run: () => context.setRebateTarget(account) },
      { key: "cashflow", label: "资金收支", permission: "order.event.post", run: () => void context.openCashflow(account) },
    );
  }
  if (isEditableAccountType(row.inventory_type)) {
    if (can("order.update")) otherActions.push({
      key: "edit", label: "编辑", permission: "order.update", disabled: context.editingAccount !== null,
      run: () => void context.openEditor(account, row.id),
    });
    if (can("order.event.post") && row.order_type !== "DG") otherActions.push({
      key: "void", label: "取消", permission: "order.event.post", danger: true,
      disabled: account.status === "SOLD" || account.status === "VOID", run: () => context.handleInventoryAction("void", account),
    });
  }

  const menuActions = context.mobile ? [...sale, ...operationActions, ...otherActions] : operationActions;
  const label = context.mobile ? "操作" : "运营";
  const menu = menuActions.length ? <Dropdown
    trigger={["click"]} placement="bottomLeft"
    onOpenChange={(open) => { if (open && operations.length) void context.loadExecution(account, true); }}
    menu={{
      className: "inventory-operation-menu",
      items: menuActions.map(({ key, label, danger, disabled, run }) => ({ key, label, danger, disabled, onClick: run })),
      onClick: ({ domEvent }) => domEvent.stopPropagation(),
    }}
  >
    <PermissionButton permission={menuActions[0].permission}
      type={context.mobile ? "primary" : "link"} size={context.mobile ? undefined : "small"}
      aria-label={label} aria-haspopup="menu"
      onClick={(event) => event.stopPropagation()}>
      {label}
    </PermissionButton>
  </Dropdown> : null;
  if (context.mobile) return menu;
  return <Space className="inventory-row-actions" size={4}>
    {sale.map(actionButton)}
    {menu}
    {otherActions.map(actionButton)}
  </Space>;
}
