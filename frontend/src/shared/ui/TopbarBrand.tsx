import { useState } from "react";
import { logoUrl } from "../api/branding.api";
import { useBranding } from "../state/branding";

export function BrandMark({ className = "app-brand__mark" }: { className?: string }) {
  const { name, logo } = useBranding();
  const [failed, setFailed] = useState<string>();
  if (logo && failed !== logo) {
    return <img className={className} src={logoUrl(logo)} alt="" aria-hidden onError={() => setFailed(logo)} />;
  }
  return <span className={className} aria-hidden>{Array.from(name)[0]}</span>;
}

export function SidebarBrand() {
  const { name, shortName, isDefaultName } = useBranding();
  return <div className="app-brand" title={name}>
    <BrandMark />
    <span className="app-brand__name">{shortName}</span>
    {isDefaultName && <span>ERP</span>}
  </div>;
}

export function TopbarBrand() {
  const { shortName } = useBranding();
  return <span className="app-brand topbar__brand" title={shortName}>
    <BrandMark /><span className="app-brand__name">{shortName}</span>
  </span>;
}
