import { H5SettingsIcon } from "../../shared/H5SettingsIcon";
import "./H5UserIdentity.css";

function roleIcon(role: string) {
  switch (role) {
    case "ADMIN":
    case "CUSTOM_SUPER_ADMIN": return "safety";
    case "FINANCE": return "money";
    case "AUDITOR": return "review";
    default: return "person";
  }
}

export function H5UserName({ name }: { name: string }) {
  return <>
    <span className="h5-user-avatar" aria-hidden>{Array.from(name?.trim() || "员")[0]}</span>
    {name || "—"}
  </>;
}

export function H5UserRole({ code, label }: { code: string; label: string }) {
  const icon = roleIcon(code);
  return <span className="h5-user-role" data-icon={icon}>
    <H5SettingsIcon name={icon} size={14} />{label}
  </span>;
}
