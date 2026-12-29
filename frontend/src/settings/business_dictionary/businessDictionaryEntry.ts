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

export async function saveDictionary(overrides: DictionaryDocument["overrides"], revision: string) {
  const { data } = await api.put<DictionaryDocument>("/business-dictionary", {
    overrides, expected_revision: revision,
  });
  return validateDictionary(data);
}

export function validateDictionary(data: DictionaryDocument) {
  if (!data?.revision || typeof data.revision !== "string" || !data.overrides ||
    typeof data.overrides !== "object" || Array.isArray(data.overrides) ||
    Object.values(data.overrides).some(value => typeof value !== "string")) {
    throw new Error("业务字典数据格式无效");
  }
  return data;
}
