import { Space } from "antd";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import type { BusinessPeriodPickerProps } from "../BusinessPeriodPicker";
import { ListFilterToggle } from "../filters/ListFilterToggle";
import { DesktopToolbar } from "./DesktopToolbar";

export type ListFilterOptions = {
  /** 搜索排在日期之前。手机端常驻查询用 primaryControl，折叠区搜索用此项。 */
  searchControl?: ReactNode;
  primaryControl?: ReactNode;
  periodControl?: ReactElement<BusinessPeriodPickerProps> | null;
  periodSuffix?: ReactNode;
  filters?: ReactNode;
  shortcuts?: ReactNode;
  sortAction?: ReactNode;
  activeFilterCount?: number;
  filterClassName?: string;
  filterLayout?: "space" | "flex" | "period";
  exportAction?: ReactNode;
};

export function ListFilterBar({ searchControl, primaryControl, periodControl, periodSuffix, filters, shortcuts, sortAction, activeFilterCount = 0, filterClassName = "", filterLayout = "space", exportAction, mobile, mobileAction, expanded, onToggle }: ListFilterOptions & {
  mobile: boolean;
  mobileAction?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
}) {
  const filterId = useId();
  if (!searchControl && !filters && !primaryControl && !periodControl && !exportAction && !sortAction && !shortcuts) return null;
  if (!mobile) return <DesktopToolbar id={filterId} className={filterClassName}
    criteria={<>{searchControl}{periodControl}{primaryControl}{filters}</>} shortcuts={shortcuts}
    tools={<>{sortAction}{exportAction}</>} />;
  const presets = periodControl && cloneElement(periodControl, { part: "presets" });
  const range = periodControl && cloneElement(periodControl, { part: "range" });
  const toggle = <ListFilterToggle expanded={expanded} panelId={filterId} onToggle={onToggle} activeFilterCount={activeFilterCount} />;
  const collapsible = Boolean(searchControl || periodControl || filters || shortcuts || sortAction || exportAction);
  const className = [
    "ui-filter-bar ui-filter-bar--spaced",
    filterLayout === "period" && "ui-filter-bar--period-flex",
    filterClassName,
  ].filter(Boolean).join(" ");
  const showPresets = periodControl?.props.showPresetsOutsideFilter;
  const controls = <>{!collapsible && <>{primaryControl}{periodSuffix}</>}{searchControl}{searchControl && sortAction}{!showPresets && presets}{range}{shortcuts}{filters}{!searchControl && sortAction}{exportAction}</>;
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
