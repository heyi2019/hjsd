import { ListFilterResetButton, type FilterFocusTarget } from "../filters/ListFilterResetButton";

type FilteredListEmptyProps = {
  subject: string;
  clearLabel: string;
  onClear?: () => void;
  focusTarget?: FilterFocusTarget;
  disabled?: boolean;
  compact?: boolean;
  shortHint?: boolean;
};

/** 筛选无结果时保留可访问的清空入口。仅能重置全部条件时传入 onClear。 */
export function FilteredListEmpty({ subject, clearLabel, onClear, focusTarget, disabled, compact, shortHint }: FilteredListEmptyProps) {
  return <div>
    <div>没有符合条件的{subject}{shortHint ? "" : "，请调整筛选条件"}</div>
    {onClear && <ListFilterResetButton label={clearLabel} desktopLabel="清空筛选" onReset={onClear}
      focusTarget={focusTarget} disabled={disabled} compact={compact} />}
  </div>;
}
