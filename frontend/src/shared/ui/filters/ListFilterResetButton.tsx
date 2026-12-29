import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Button } from "antd";
import type { RefObject } from "react";
import { useListFilterFocus } from "./ListFilterFocus";

export type FilterFocusTarget = RefObject<{ focus(): void }>;

type Props = {
  label: string;
  desktopLabel?: string;
  onReset: () => void;
  focusTarget?: FilterFocusTarget;
  periodFocus?: "currentPeriod" | "allPeriods";
  disabled?: boolean;
  compact?: boolean;
};

export function ListFilterResetButton({ label, desktopLabel, onReset, focusTarget, periodFocus, disabled, compact }: Props) {
  const mobile = useH5Viewport();
  const targets = useListFilterFocus();
  const reset = () => {
    onReset();
    if (mobile) {
      (focusTarget?.current ?? (focusTarget ? targets?.filterToggle.current : targets?.allPeriods.current)
        ?? targets?.filterToggle.current)?.focus();
    } else {
      const preset = periodFocus && targets?.[periodFocus].current;
      const target = focusTarget?.current ?? (preset?.disabled ? null : preset);
      (target ?? targets?.search.current ?? targets?.allPeriods.current)?.focus();
    }
  };

  if (compact) return <button type="button" className="ui-period-shortcut" disabled={disabled} onClick={reset}>{label}</button>;
  return <Button type="link" aria-label={label} disabled={disabled} onClick={reset}>{!mobile && desktopLabel ? desktopLabel : label}</Button>;
}
