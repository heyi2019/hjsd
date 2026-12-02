import { FilterOutlined } from "@ant-design/icons";
import { Button, Card, Space } from "antd";
import { useId, useState, type ReactNode } from "react";
import { useMobileViewport } from "../hooks/useMobileViewport";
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
  if (!filters && !primaryControl && (mobile || !exportAction)) return null;
  const className = `ui-filter-bar ui-filter-bar--spaced ${filterClassName}`;
  const controls = <>{(!mobile || !filters) && primaryControl}{filters}{!mobile && exportAction}</>;
  const bar = filterLayout === "flex"
    ? <div id={filterId} className={className}>{controls}</div>
    : <Space id={filterId} wrap className={className}>{controls}</Space>;
  if (!mobile || !filters) return bar;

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

type FooterProps = {
  createAction?: ReactNode;
  exportAction?: ReactNode;
};

export function MobileListFooter({ createAction, exportAction }: FooterProps) {
  return <div className="ui-mobile-list-footer">
    <Space wrap>{createAction}{exportAction}</Space>
  </div>;
}

export function ListPanelCard({ title, showMobileTitle = false, className = "", notices, createAction, exportAction, stats, children, ...toolbar }: ToolbarProps & FooterProps & {
  title: string;
  showMobileTitle?: boolean;
  className?: string;
  notices?: ReactNode;
  stats?: ReactNode;
  children: ReactNode;
}) {
  const mobile = useMobileViewport();
  const [expanded, setExpanded] = useState(false);
  return <Card className={`glass ${className}${mobile ? " ui-list-card--mobile" : ""}`} title={!mobile || showMobileTitle ? title : undefined} extra={mobile ? undefined : createAction}>
    {notices}
    <ListFilterBar {...toolbar} exportAction={exportAction} mobile={mobile} expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
    {stats}
    {children}
    {mobile && <MobileListFooter createAction={createAction} exportAction={exportAction} />}
  </Card>;
}
