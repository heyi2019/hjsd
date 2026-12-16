import { useState, type ReactNode } from "react";
import { PermissionButton } from "../../../shared/ui";
import { Popover } from "antd";
import { DownOutlined } from "@ant-design/icons";
import { useSession } from "../../../shared/state/session";
import type { H5Action } from "@h5/shared/ui/H5Actions";

export type ContractAction = H5Action & { icon?: ReactNode };

function contractActionButton({ permission, label, icon, danger, disabled, run }: ContractAction) {
  return <PermissionButton permission={permission} size="small" icon={icon} danger={danger} disabled={disabled} onClick={run}>
    {label}
  </PermissionButton>;
}

export function ContractRowActions({ actions, available }: { actions: ContractAction[]; available: string[] }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const allowed = actions.filter(action => can(action.permission));
  const main = allowed.find(action => ["pay", "deliver"].includes(action.key) && available.includes(action.key));
  const more = allowed.filter(action => action !== main);
  return <div className="contract-actions">
    {main && contractActionButton(main)}
    {more.length > 0 && <Popover placement="bottomRight" trigger="click" open={open} onOpenChange={setOpen}
      destroyOnHidden content={<div className="contract-menu" onClick={() => setOpen(false)}>
        {more.map(action => <div key={action.key}>{contractActionButton(action)}</div>)}
      </div>}>
      <PermissionButton permission={more[0].permission} type="text" size="small" aria-expanded={open}>更多<DownOutlined aria-hidden /></PermissionButton>
    </Popover>}
  </div>;
}
