import type { AppSelectProps } from "../Select";
import { Select } from "../Select";

export function ToolbarMultiSelect({ selectedLabels, ...props }: AppSelectProps & { selectedLabels: string[] }) {
  return <Select {...props} mode="multiple" toolbarLabels={selectedLabels} />;
}
