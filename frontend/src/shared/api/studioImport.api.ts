import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export interface StudioImportPreview {
  rows: { row: number; occurred_on: string; direction: string; pool_name: string; category: string; amount: string; note: string | null }[];
  errors: { row: number; message: string }[];
  duplicate?: { actor: string; imported_at: string; count: number; income: string; expense: string; confirmation: string } | null;
}
function upload(file: File) {
  const form = new FormData();
  form.append("file", file);
  return form;
}
export const studioImportApi = {
  template: () => api.get<Blob>("/studio-imports/template", { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  preview: (file: File) => api.post<StudioImportPreview>("/studio-imports/preview", upload(file), { readOnlyPost: true } as CacheAwareRequestConfig).then(r => r.data),
  execute: (file: File, key: string, confirmation?: string) => api.post<{ count: number }>("/studio-imports/execute", upload(file), {
    headers: { "Idempotency-Key": key, ...(confirmation ? { "X-Duplicate-Confirmation": confirmation } : {}) },
    timeout: 120_000,
  }).then(r => r.data),
};
