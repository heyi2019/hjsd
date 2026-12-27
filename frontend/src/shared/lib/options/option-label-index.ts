import type { OptionItem } from "@/shared/api/types/common";

// 仅索引实际展示的词典。重新加载后数组更换，旧索引随旧数组回收。
const labelIndexes = new WeakMap<OptionItem[], Map<string, string>>();

export function lookupOptionLabel(options: OptionItem[] | null | undefined, value: string) {
  if (!options?.length) return undefined;
  let labels = labelIndexes.get(options);
  if (!labels) {
    labels = new Map();
    for (const item of options) {
      // 与原先的 find 一致，重复编码以首条为准。
      if (!labels.has(item.value)) labels.set(item.value, item.label);
    }
    labelIndexes.set(options, labels);
  }
  return labels.get(value);
}
