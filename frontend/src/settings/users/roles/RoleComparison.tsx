import { useState } from "react";
import type { ManagedRole } from "@/shared/api/roles.api";
import { Select } from "@/shared/ui";
import { PERMISSION_LABEL } from "@/shared/lib/labels";
import { roleName, sensitive } from "./rolePermissionRules";

export function RoleComparison({ roles }: { roles: ManagedRole[] }) {
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<string>();
  const [right, setRight] = useState<string>();
  if (roles.length < 2) return null;
  const a = roles.find(r => r.code === left) ?? roles[0];
  const b = roles.find(r => r.code === right && r !== a) ?? roles.find(r => r !== a)!;
  const common = a.permissions.filter(code => b.permissions.includes(code)).length;
  return <details className="role-compare" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>权限对比</summary>
    {open && <><div className="role-compare__columns">{[a, b].map((role, index) => {
      const other = index ? a : b;
      const unique = role.permissions.filter(code => !other.permissions.includes(code));
      return <div key={index}>
        <Select aria-label={index ? "右侧角色" : "左侧角色"} value={role.code}
          options={roles.map(r => ({ value: r.code, label: roleName(r), disabled: r === other }))}
          onChange={index ? setRight : setLeft} />
        <strong>仅{index ? "右" : "左"}侧 · {unique.length} 项</strong>
        {unique.map(code => <div key={code}>{PERMISSION_LABEL[code] ?? code}
          {sensitive(code) && <span className="role-sensitive">敏感</span>}</div>)}
      </div>;
    })}</div>
    共同权限 {common} 项 · {a.permissions.length + b.permissions.length - 2 * common} 项差异</>}
  </details>;
}
