import { BUSINESS_DICTIONARY_ENTRIES as entries, type BusinessDictionaryEntry } from "./businessDictionaryData";
import type { DictionaryDocument } from "./businessDictionaryEntry";

export type Texts = Record<string, string>;
const groups = ["基础信息", "业务动作", "状态机", "返点规则", "分润规则", "取消模型", "入库规则"];

export function groupOf(entry: BusinessDictionaryEntry) {
  const prefix = entry.label.split(" · ")[0];
  return groups.includes(prefix) ? prefix : groups[0];
}

export const sections = groups.map(group => ({
  group, entries: entries.filter(entry => groupOf(entry) === group),
}));

export function effectiveTexts(doc: DictionaryDocument): Texts {
  return Object.fromEntries(entries.map(entry => [entry.id, doc.overrides[entry.id] ?? entry.defaultText]));
}

export function overridesFor(doc: DictionaryDocument, draft: Texts) {
  const overrides = { ...doc.overrides };
  for (const { id, defaultText } of entries) {
    if (draft[id] === defaultText) delete overrides[id];
    else overrides[id] = draft[id];
  }
  return overrides;
}

// 以打开编辑器时的版本为基准，未编辑的条目以服务器为准。
export function mergeDraft(base: Texts, draft: Texts, latest: Texts) {
  const merged = { ...latest };
  const conflicts: BusinessDictionaryEntry[] = [];
  for (const entry of entries) {
    const { id } = entry;
    if (draft[id] === base[id] || draft[id] === latest[id]) continue;
    merged[id] = draft[id];
    if (latest[id] !== base[id]) conflicts.push(entry);
  }
  return { merged, conflicts };
}
