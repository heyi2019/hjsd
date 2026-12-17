import type { ReactNode } from "react";

/** 每份选项列表独立使用，首次搜索时才转换标签。 */
export function createOptionLabelFilter() {
  const labels = new Map<string, string>();
  let previous = "";
  let keyword = "";
  return (input: string, option?: { label?: ReactNode }) => {
    if (input !== previous) {
      previous = input;
      keyword = input.trim().toLocaleLowerCase();
    }
    if (!keyword) return true;
    const label = String(option?.label ?? "");
    let normalized = labels.get(label);
    if (normalized === undefined) {
      normalized = label.toLocaleLowerCase();
      labels.set(label, normalized);
    }
    return normalized.includes(keyword);
  };
}
