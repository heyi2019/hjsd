import { AuditOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, MergeOutlined,
  ShoppingCartOutlined, StopOutlined, WalletOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { Dropdown, Space, type MenuProps } from "antd";
import { useSession, type Permission } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui";
import "./H5Actions.css";

/** 独立记录使用 Space 分组。已有内容布局的记录保留原生标签，避免多包一层。 */
export function H5Actions({ as: Tag, children, className, wrap = true }: {
  as?: "span" | "div" | "article";
  children: ReactNode;
  className?: string;
  wrap?: boolean;
}) {
  const classes = className ? `${className} h5-inline-actions` : "h5-inline-actions";
  return Tag ? <Tag className={classes}>{children}</Tag>
    : <Space wrap={wrap} className={classes}>{children}</Space>;
}

export type H5Action = {
  key: string;
  label: string;
  permission: Permission;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
  run: () => void;
};

const ACTION_ICONS: Record<string, typeof EditOutlined> = {
  edit: EditOutlined, sale: ShoppingCartOutlined, merge: MergeOutlined, status: StopOutlined,
  cancel: StopOutlined, void: StopOutlined, delete: DeleteOutlined,
  allocation: AuditOutlined, cashflow: WalletOutlined, rebate: WalletOutlined,
};

export function H5ActionMenu({ actions, onOpen }: { actions: H5Action[]; onOpen?: () => void }) {
  const { can } = useSession();
  const allowed = actions.filter((action) => can(action.permission));
  if (!allowed.length) return null;

  const regular = allowed.filter((action) => !action.danger);
  const destructive = allowed.filter((action) => action.danger);
  const item = ({ key, label, title, danger, disabled, run }: H5Action) => {
    const Icon = ACTION_ICONS[key] ?? (danger ? StopOutlined : EllipsisOutlined);
    return { key, label, title, icon: <Icon aria-hidden />, danger, disabled, onClick: run };
  };
  const items: MenuProps["items"] = regular.map(item);
  if (regular.length && destructive.length) items.push({ type: "divider" });
  items.push(...destructive.map(item));

  return <Dropdown trigger={["click"]} placement="bottomRight" onOpenChange={(open) => { if (open) onOpen?.(); }}
    menu={{ items, className: "h5-actions-menu", onClick: ({ domEvent }) => domEvent.stopPropagation() }}>
    <PermissionButton permission={allowed[0].permission} className="h5-actions-trigger" type="primary" aria-label="操作" aria-haspopup="menu">操作</PermissionButton>
  </Dropdown>;
}
