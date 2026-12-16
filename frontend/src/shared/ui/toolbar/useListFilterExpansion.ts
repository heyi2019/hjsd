import { useState } from "react";

/** 展开状态由列表持有，工具栏在桌面和手机布局间切换时沿用同一状态。 */
export function useListFilterExpansion() {
  const [expanded, setExpanded] = useState(false);
  return {
    expanded,
    onToggle: () => setExpanded(open => !open),
    collapse: () => setExpanded(false),
  };
}
