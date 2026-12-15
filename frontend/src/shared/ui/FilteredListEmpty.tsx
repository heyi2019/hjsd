import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Button } from "antd";

type FilteredListEmptyProps = {
  subject: string;
  clearLabel: string;
  onClear?: () => void;
  compact?: boolean;
  shortHint?: boolean;
};

/** 筛选无结果时保留可访问的清空入口。仅能重置全部条件时传入 onClear。 */
export function FilteredListEmpty({ subject, clearLabel, onClear, compact, shortHint }: FilteredListEmptyProps) {
  const mobile = useH5Viewport();
  return <div>
    <div>没有符合条件的{subject}{shortHint ? "" : "，请调整筛选条件"}</div>
    {onClear && (compact
      ? <button type="button" className="ui-period-shortcut" onClick={onClear}>{clearLabel}</button>
      : <Button type="link" aria-label={clearLabel} onClick={onClear}>{mobile ? clearLabel : "清空筛选"}</Button>)}
  </div>;
}
