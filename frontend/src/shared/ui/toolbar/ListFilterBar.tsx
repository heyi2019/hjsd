import { Space } from "antd";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import type { BusinessPeriodPickerProps } from "../BusinessPeriodPicker";
import { ListFilterToggle } from "../filters/ListFilterToggle";
import { DesktopToolbar } from "./DesktopToolbar";

export type ListFilterOptions = {
  primaryControl?: ReactNode;
  filterAfterPrimary?: boolean;
  periodControl?: ReactElement<BusinessPeriodPickerProps> | null;
  periodSuffix?: ReactNode;
  filters?: ReactNode;
  shortcuts?: ReactNode;
  sortAction?: ReactNode;
  activeFilterCount?: number;
  filterClassName?: string;
  filterLayout?: "space" | "flex" | "period";
  exportAction?: ReactNode;
  collapseDesktopFilters?: boolean;
};

export function ListFilterBar({ primaryControl, filterAfterPrimary, periodControl, periodSuffix, filters, shortcuts, sortAction, activeFilterCount = 0, filterClassName = "", filterLayout = "space", exportAction, collapseDesktopFilters, mobile, mobileAction, expanded, onToggle }: ListFilterOptions & {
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
  const leadingFilter = filterAfterPrimary && Boolean(presets);
  if (!mobile) return <DesktopToolbar className={filterClassName}
    criteria={<>{leadingFilter ? <>{primaryControl}{toggle}{presets}</> : <>{presets}{primaryControl}{toggle}</>}
      {expanded && <div id={filterId} className="ui-desktop-filter-fields">{range}{filters}</div>}
    </>} shortcuts={shortcuts} tools={<>{sortAction}{exportAction}</>} />;

  const collapsible = Boolean(periodControl || filters || shortcuts || sortAction || exportAction);
  const className = [
    "ui-filter-bar ui-filter-bar--spaced",
    filterLayout === "period" && "ui-filter-bar--period-flex",
    filterClassName,
  ].filter(Boolean).join(" ");
  const showPresets = periodControl?.props.showPresetsOutsideFilter;
  const controls = <>{!collapsible && <>{primaryControl}{periodSuffix}</>}{!showPresets && presets}{range}{shortcuts}{filters}{sortAction}{exportAction}</>;
  const bar = filterLayout !== "space"
    ? <div id={filterId} className={className}>{controls}</div>
    : <Space id={filterId} wrap className={className}>{controls}</Space>;
  if (!collapsible) return bar;

  return <>
    <div className="ui-h5-list-query">
      {showPresets && primaryControl && <div className="ui-h5-period-primary">{primaryControl}</div>}
      {showPresets && (periodSuffix ? <div className="ui-h5-period-presets">{presets}{periodSuffix}</div> : presets)}
      {!showPresets && <>{primaryControl}{periodSuffix}</>}
      {toggle}
      {mobileAction}
    </div>
    {expanded && bar}
  </>;
}
