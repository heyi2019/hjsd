import type { ReactNode } from "react";
import { CopyableValue } from "../CopyableValue";
import { DesktopDetailFields, type DesktopDetailField } from "./DesktopDetailFields";
import { DetailSectionHeading } from "./DetailSectionHeading";
import "./ExpandedDetailSection.css";

/** PC 展开行中的明细分组。编号是否可见由业务列表的列配置决定。 */
export function ExpandedDetailSection({ title, icon, count, identifier, fields, className = "", children }: {
  title: string;
  icon: ReactNode;
  count?: ReactNode;
  fields?: DesktopDetailField[];
  identifier?: { label: string; value: string };
  className?: string;
  children?: ReactNode;
}) {
  return <section className={`ui-expanded-section ui-desktop-detail-section ${className}`}>
    <DetailSectionHeading
      title={<><span aria-hidden className="ui-expanded-section__icon">{icon}</span>{title}</>}
      aside={(identifier || count) && <>
        {identifier && <span className="ui-expanded-section__id">
          {identifier.label}<CopyableValue inline {...identifier} />
        </span>}
        {count && <span className="ui-expanded-section__count">{count}</span>}
      </>}
    />
    {fields && <DesktopDetailFields fields={fields} />}
    {children}
  </section>;
}
