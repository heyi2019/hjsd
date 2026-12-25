import { Space } from "antd";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import type { BusinessPeriodPickerProps } from "../BusinessPeriodPicker";
import { ListFilterToggle } from "../ListFilterToggle";
import { DesktopToolbar } from "./DesktopToolbar";

export type ListFilterOptions = {
  primaryControl?: ReactNode;
  periodControl?: ReactElement<BusinessPeriodPickerProps> | null;
  filters?: ReactNode;
  shortcuts?: ReactNode;
  sortAction?: ReactNode;
  activeFilterCount?: number;
  filterClassName?: string;
  filterLayout?: "space" | "flex";
  exportAction?: ReactNode;
  pinMobileExport?: boolean;
  collapseDesktopFilters?: boolean;
};

export function ListFilterBar({ primaryControl, periodControl, filters, shortcuts, sortAction, activeFilterCount = 0, filterClassName = "", filterLayout = "space", exportAction, pinMobileExport, collapseDesktopFilters, mobile, mobileAction, expanded, onToggle }: ListFilterOptions & {
  mobile: boolean;
  mobileAction?: ReactNode;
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
  const controls = <>{!collapsible && primaryControl}{range}{shortcuts}{filters}{sortAction}{!pinMobileExport && exportAction}</>;
  const bar = filterLayout === "flex"
    ? <div id={filterId} className={className}>{controls}</div>
    : <Space id={filterId} wrap className={className}>{controls}</Space>;
  if (!collapsible) return bar;

  return <>
    <div className="ui-h5-list-query">
      {presets && primaryControl ? <Space wrap size="small">{presets}{primaryControl}</Space> : presets ?? primaryControl}
      {toggle}
      {pinMobileExport && exportAction}
      {mobileAction}
    </div>
    {expanded && bar}
  </>;
}
