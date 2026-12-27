import type { ReactNode } from "react";
import "./DetailSectionHeading.css";

export function DetailSectionHeading({ title, aside }: {
  title: ReactNode;
  aside?: ReactNode;
}) {
  return <header className="ui-detail-section-heading">
    <h3 className="ui-detail-section-heading__title">{title}</h3>
    {aside && <div className="ui-detail-section-heading__aside">{aside}</div>}
  </header>;
}
