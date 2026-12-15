import { useListFilterFocus } from "./ListFilterFocus";
import type { RefObject } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Button } from "antd";

type FilteredListEmptyProps = {
  subject: string;
  clearLabel: string;
  onClear?: () => void;
  focusTarget?: RefObject<{ focus(): void }>;
  disabled?: boolean;
  compact?: boolean;
  shortHint?: boolean;
};

/** 筛选无结果时保留可访问的清空入口。仅能重置全部条件时传入 onClear。 */
export function FilteredListEmpty({ subject, clearLabel, onClear, focusTarget, disabled, compact, shortHint }: FilteredListEmptyProps) {
  const mobile = useH5Viewport();
  const targets = useListFilterFocus();
  const clear = () => {
    onClear?.();
    if (!mobile) (focusTarget?.current ?? targets?.search.current ?? targets?.allPeriods.current)?.focus();
  };
  return <div>
    <div>没有符合条件的{subject}{shortHint ? "" : "，请调整筛选条件"}</div>
    {onClear && (compact
      ? <button type="button" className="ui-period-shortcut" disabled={disabled} onClick={clear}>{clearLabel}</button>
      : <Button type="link" aria-label={clearLabel} disabled={disabled} onClick={clear}>{mobile ? clearLabel : "清空筛选"}</Button>)}
  </div>;
}
