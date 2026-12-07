import { FilterOutlined } from "@ant-design/icons";
import { Button, Card, Space } from "antd";
import { useId, useState, type ReactNode } from "react";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import "./ListPanelCard.css";

type ToolbarProps = {
  primaryControl?: ReactNode;
  filters?: ReactNode;
  activeFilterCount?: number;
  filterClassName?: string;
  filterLayout?: "space" | "flex";
  exportAction?: ReactNode;
};

export function ListFilterBar({ primaryControl, filters, activeFilterCount = 0, filterClassName = "", filterLayout = "space", exportAction, mobile, expanded, onToggle }: ToolbarProps & {
  mobile: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const filterId = useId();
  if (!filters && !primaryControl && !exportAction) return null;
  const collapsible = mobile && Boolean(filters || exportAction);
  const className = `ui-filter-bar ui-filter-bar--spaced ${filterClassName}`;
  const controls = <>{!collapsible && primaryControl}{filters}{exportAction}</>;
  const bar = filterLayout === "flex"
    ? <div id={filterId} className={className}>{controls}</div>
    : <Space id={filterId} wrap className={className}>{controls}</Space>;
  if (!collapsible) return bar;

  return <>
    <div className="ui-mobile-list-query">
      {primaryControl}
      <Button icon={<FilterOutlined aria-hidden />} aria-expanded={expanded} aria-controls={expanded ? filterId : undefined} onClick={onToggle}>
        {activeFilterCount ? `筛选 · ${activeFilterCount}` : "筛选"}
      </Button>
    </div>
    {expanded && bar}
  </>;
}

export function ListPanelCard({ title, headingLevel = 2, showMobileTitle = false, className = "", notices, createAction, stats, children, ...toolbar }: ToolbarProps & {
  title: string;
  headingLevel?: 2 | 3;
  createAction?: ReactNode;
  showMobileTitle?: boolean;
  className?: string;
  notices?: ReactNode;
  stats?: ReactNode;
  children: ReactNode;
}) {
  const mobile = useMobileViewport();
  const [expanded, setExpanded] = useState(false);
  const showHeader = !mobile || showMobileTitle || Boolean(createAction);
  const heading = headingLevel === 3 ? <h3 className="ui-card-heading">{title}</h3> : <h2 className="ui-card-heading">{title}</h2>;
  return <Card className={`glass ${className}${mobile ? " ui-list-card--mobile" : ""}`} title={showHeader ? heading : undefined} extra={createAction}>
    {notices}
    <ListFilterBar {...toolbar} mobile={mobile} expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
    {stats}
    {children}
  </Card>;
}
