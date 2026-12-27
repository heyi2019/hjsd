import type { ReactNode } from "react";
import "./DesktopDetailFields.css";

export type DesktopDetailField = {
  key: string;
  label: ReactNode;
  value: ReactNode;
  span?: 2 | "full";
  className?: string;
};

export function DesktopDetailFields({ fields }: { fields: DesktopDetailField[] }) {
  if (!fields.length) return null;

  return <div className="ui-desktop-detail-fields">
    <dl className="ui-desktop-detail-fields__grid">
      {fields.map(({ key, label, value, span, className }) => (
        <div key={key} className={`ui-desktop-detail-fields__item${className ? ` ${className}` : ""}`} data-span={span} data-field-key={key}>
          <dt>{label}</dt>
          <dd>{value == null || value === "" || value === "-" ? <span className="ui-desktop-detail-empty">—</span> : value}</dd>
        </div>
      ))}
    </dl>
  </div>;
}
