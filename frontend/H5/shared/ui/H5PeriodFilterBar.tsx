import { ListFilterFocusScope } from "@/shared/ui/filters/ListFilterFocus";
import { ListFilterBar, type ListFilterOptions } from "@/shared/ui/toolbar/ListFilterBar";
import { useListFilterExpansion } from "@/shared/ui/toolbar/useListFilterExpansion";

export function H5PeriodFilterBar({ periodControl }: { periodControl: NonNullable<ListFilterOptions["periodControl"]> }) {
  const { expanded, onToggle } = useListFilterExpansion();
  return <ListFilterFocusScope>
    <ListFilterBar mobile periodControl={periodControl} expanded={expanded} onToggle={onToggle} />
  </ListFilterFocusScope>;
}
