import type { AppSelectProps } from "../Select";
import { Select } from "../Select";
import { toolbarSelectionWidth } from "./toolbarSelectionWidth";

export function ToolbarMultiSelect({ selectedLabels, className, style, ...props }: AppSelectProps & { selectedLabels: string[] }) {
  return <Select {...props} mode="multiple" className={["ui-filter-multi", className].filter(Boolean).join(" ")} style={{ ...style, width: toolbarSelectionWidth(selectedLabels) }} />;
}
