import { api, captureReadScope } from "@/shared/api/client";
import type { CacheAwareRequestConfig } from "@/shared/api/getCache";
import { createEntryRead } from "@/shared/state/entryRead";

export type DictionaryDocument = { overrides: Record<string, string>; revision: string };
const entry = createEntryRead<DictionaryDocument>("/settings");

function load() {
  return api.get<DictionaryDocument>("/business-dictionary", {
    refreshCache: true,
  } as CacheAwareRequestConfig).then(response => response.data);
}

// 桌面直达设置时，默认页签固定为业务字典。手机目录不需要读取字典。
export function prepareDictionaryEntry() {
  if (window.location.hash !== "#/settings") return;
  entry.offer(load(), captureReadScope());
  return entry.clear;
}

export function readDictionary() {
  return entry.read(load);
}
