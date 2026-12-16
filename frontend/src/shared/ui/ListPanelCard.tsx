import { ListFilterFocusScope } from "@/shared/ui/ListFilterFocus";
import { DesktopToolbar } from "./toolbar/DesktopToolbar";
import { ListFilterToggle } from "./ListFilterToggle";
import { Card, Space } from "antd";
import { cloneElement, useId, useState, type ReactElement, type ReactNode } from "react";
import type { BusinessPeriodPickerProps } from "./BusinessPeriodPicker";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./ListPanelCard.css";
import { HelpHint } from "./HelpHint";

type ToolbarProps = {
  primaryControl?: ReactNode;
  periodControl?: ReactElement<BusinessPeriodPickerProps> | null;
  filters?: ReactNode;
  shortcuts?: ReactNode;
  sortAction?: ReactNode;
  activeFilterCount?: number;
  filterClassName?: string;
  filterLayout?: "space" | "flex";
  exportAction?: ReactNode;
  collapseDesktopFilters?: boolean;
};

export function ListFilterBar({ primaryControl, periodControl, filters, shortcuts, sortAction, activeFilterCount = 0, filterClassName = "", filterLayout = "space", exportAction, collapseDesktopFilters, mobile, expanded, onToggle }: ToolbarProps & {
  mobile: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const filterId = useId();
  if (!filters && !primaryControl && !periodControl && !exportAction && !sortAction && !shortcuts) return null;
  if (!mobile && (!collapseDesktopFilters || !(periodControl || filters))) return <DesktopToolbar id={filterId} className={filterClassName}
    criteria={<>{periodControl}{primaryControl}{filters}</>} shortcuts={shortcuts}
    tools={<>{sortAction}{exportAction}</>} />;
  const presets = periodControl && cloneElement(periodControl, { part: "presets" });
  const range = periodControl && cloneElement(periodControl, { part: "range" });
  const toggle = <ListFilterToggle expanded={expanded} panelId={filterId} onToggle={onToggle} activeFilterCount={activeFilterCount} />;
  if (!mobile) return <DesktopToolbar className={filterClassName}
    criteria={<>{presets}{primaryControl}{toggle}
      {expanded && <div id={filterId} className="ui-desktop-filter-fields">{range}{filters}</div>}
    </>} shortcuts={shortcuts} tools={<>{sortAction}{exportAction}</>} />;

  const collapsible = Boolean(periodControl || filters || shortcuts || sortAction || exportAction);
  const className = `ui-filter-bar ui-filter-bar--spaced ${filterClassName}`;
  const controls = <>{!collapsible && primaryControl}{range}{shortcuts}{filters}{sortAction}{exportAction}</>;
  const bar = filterLayout === "flex"
    ? <div id={filterId} className={className}>{controls}</div>
    : <Space id={filterId} wrap className={className}>{controls}</Space>;
  if (!collapsible) return bar;

  return <>
    <div className="ui-h5-list-query">
      {presets && primaryControl ? <Space wrap size="small">{presets}{primaryControl}</Space> : presets ?? primaryControl}
      {toggle}
    </div>
    {expanded && bar}
  </>;
}

export function ListPanelCard({ title, titleExtra, help, headingLevel = 2, showH5Title = false, className = "", notices, createAction, stats, desktopLayout, children, ...toolbar }: ToolbarProps & {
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
  const [expanded, setExpanded] = useState(false);
  const showHeader = !mobile || showH5Title || Boolean(createAction) || Boolean(help);
  const heading = headingLevel === 3 ? <h3 className="ui-card-heading" aria-label={title}>{title}{help ? <HelpHint label={title}>{help}</HelpHint> : null}</h3> : <h2 className="ui-card-heading" aria-label={title}>{title}{help ? <HelpHint label={title}>{help}</HelpHint> : null}</h2>;
  const detached = !mobile && desktopLayout;
  const bar = <ListFilterBar {...toolbar} mobile={mobile} expanded={expanded} onToggle={() => setExpanded(value => !value)} />;
  return <ListFilterFocusScope>
    {detached === "report" && <div className="desktop-report-bar">{bar}</div>}
    {detached && stats}
    <Card className={`glass ${className}${mobile ? " ui-list-card--h5" : " ui-list-card--summary"}`} title={showHeader ? <>{heading}{titleExtra}</> : undefined} extra={createAction}>
    {notices}
    {detached !== "report" && bar}
    {!detached && stats}
    {children}
    </Card>
  </ListFilterFocusScope>;
}

export function H5PeriodFilterBar({ periodControl }: { periodControl: NonNullable<ToolbarProps["periodControl"]> }) {
  const [expanded, setExpanded] = useState(false);
  return <ListFilterFocusScope>
    <ListFilterBar mobile periodControl={periodControl} expanded={expanded} onToggle={() => setExpanded(value => !value)} />
  </ListFilterFocusScope>;
}
