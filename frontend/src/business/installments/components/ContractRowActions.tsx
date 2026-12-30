import { useState, type ReactNode } from "react";
import { PermissionButton } from "../../../shared/ui";
import { Popover } from "antd";
import { DownOutlined } from "@ant-design/icons";
import { useSession } from "../../../shared/state/session";
import type { H5Action } from "@h5/shared/ui/H5Actions";

export type ContractAction = H5Action & { icon: ReactNode };

function contractActionButton({ permission, label, icon, danger, disabled, run }: ContractAction) {
  return <PermissionButton permission={permission} size="small" icon={icon} danger={danger} disabled={disabled} onClick={run}>
    {label}
  </PermissionButton>;
}

export function ContractRowActions({ actions, available }: { actions: ContractAction[]; available: string[] }) {
  const { can } = useSession();
  const [open, setOpen] = useState<boolean | null>(null);
  const allowed = actions.filter(action => can(action.permission));
  const main = allowed.find(action => ["pay", "deliver"].includes(action.key) && available.includes(action.key));
  const more = allowed.filter(action => action !== main);
  return <div className="contract-actions">
    {main && contractActionButton(main)}
    {/* 首次打开前不为每一行挂载浮层和菜单项。权限变化时仍从当前行重新取可用操作。 */}
    {more.length > 0 && (open === null
      ? <PermissionButton permission={more[0].permission} type="text" size="small" aria-expanded={false}
        onClick={() => setOpen(true)}>更多<DownOutlined aria-hidden /></PermissionButton>
      : <Popover placement="bottomRight" trigger="click" open={open} onOpenChange={setOpen}
      destroyOnHidden content={<div className="contract-menu" onClick={() => setOpen(false)}>
        {open && more.map(action => <div key={action.key}>{contractActionButton(action)}</div>)}
      </div>}>
      <PermissionButton permission={more[0].permission} type="text" size="small" autoFocus aria-expanded={open}>更多<DownOutlined aria-hidden /></PermissionButton>
    </Popover>)}
  </div>;
}
