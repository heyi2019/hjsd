import type { ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { HelpHint } from "./HelpHint";
import { ListCard } from "./ListCard";
import { ListFilterFocusScope } from "./ListFilterFocus";
import { ListFilterBar, type ListFilterOptions } from "./toolbar/ListFilterBar";
import { useListFilterExpansion } from "./toolbar/useListFilterExpansion";
import "./ListPanelCard.css";

export function ListPanelCard({ title, titleExtra, help, headingLevel = 2, showH5Title = false, className = "", notices, createAction, stats, desktopLayout, children, ...toolbar }: ListFilterOptions & {
  title: string;
  titleExtra?: ReactNode;
  help?: ReactNode;
  headingLevel?: 2 | 3;
  createAction?: ReactNode;
  showH5Title?: boolean;
  className?: string;
  notices?: ReactNode;
  stats?: ReactNode;
  desktopLayout?: "summary" | "report";
  children: ReactNode;
}) {
  const mobile = useH5Viewport();
  const { expanded, onToggle } = useListFilterExpansion();
  const showHeader = !mobile || showH5Title || Boolean(createAction) || Boolean(help);
  const detached = !mobile && desktopLayout;
  const bar = <ListFilterBar {...toolbar} mobile={mobile} expanded={expanded} onToggle={onToggle} />;
  return <ListFilterFocusScope>
    {detached === "report" && <div className="desktop-report-bar">{bar}</div>}
    {detached && stats}
    <ListCard className={className} h5List={mobile} headingLevel={headingLevel} headingLabel={title}
      title={showHeader ? <>{title}{help ? <HelpHint label={title}>{help}</HelpHint> : null}</> : undefined}
      titleExtra={showHeader ? titleExtra : undefined} extra={createAction}>
      {notices}
      {detached !== "report" && bar}
      {!detached && stats}
      {children}
    </ListCard>
  </ListFilterFocusScope>;
}
