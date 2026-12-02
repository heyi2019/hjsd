import { Dropdown, type MenuProps } from "antd";
import { useSession, type Permission } from "../../../shared/state/session";
import { PermissionButton } from "../../../shared/ui";
import "./MobileOrderActions.css";

export type OrderRowAction = {
  key: string;
  label: string;
  permission: Permission;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
  run: () => void;
};

export function MobileOrderActions({ actions, onOpen }: { actions: OrderRowAction[]; onOpen?: () => void }) {
  const { can } = useSession();
  const allowed = actions.filter((action) => can(action.permission));
  if (!allowed.length) return null;

  const regular = allowed.filter((action) => !action.danger);
  const destructive = allowed.filter((action) => action.danger);
  const item = ({ key, label, title, danger, disabled, run }: OrderRowAction) =>
    ({ key, label, title, danger, disabled, onClick: run });
  const items: MenuProps["items"] = regular.map(item);
  if (regular.length && destructive.length) items.push({ type: "divider" });
  items.push(...destructive.map(item));

  return <Dropdown trigger={["click"]} placement="bottomRight" onOpenChange={(open) => { if (open) onOpen?.(); }}
    menu={{ items, className: "mobile-order-actions-menu", onClick: ({ domEvent }) => domEvent.stopPropagation() }}>
    <PermissionButton permission={allowed[0].permission} type="primary" aria-label="操作" aria-haspopup="menu">操作</PermissionButton>
  </Dropdown>;
}
