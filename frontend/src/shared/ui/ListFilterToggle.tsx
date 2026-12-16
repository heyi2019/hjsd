import { FilterOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useListFilterFocus } from "./ListFilterFocus";
import "./ListFilterToggle.css";

export function ListFilterToggle({ expanded, panelId, onToggle, activeFilterCount = 0 }: {
  expanded: boolean;
  panelId: string;
  onToggle: () => void;
  activeFilterCount?: number;
}) {
  const targets = useListFilterFocus();
  return <Button ref={targets?.filterToggle} className="ui-filter-toggle" icon={<FilterOutlined aria-hidden />}
    aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} onClick={onToggle}>
    {activeFilterCount ? `筛选 · ${activeFilterCount}` : "筛选"}
  </Button>;
}
