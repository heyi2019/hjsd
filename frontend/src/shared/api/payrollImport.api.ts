import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export interface PayrollImportPreview {
  rows: { row: number; month: string; employee: string; project: string; amount: string; note: string | null }[];
  errors: { row: number; message: string }[];
}
function upload(file: File) {
  const form = new FormData();
  form.append("file", file);
  return form;
}
export const payrollImportApi = {
  template: () => api.get<Blob>("/payroll-imports/template", { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  preview: (file: File) => api.post<PayrollImportPreview>("/payroll-imports/preview", upload(file), { readOnlyPost: true } as CacheAwareRequestConfig).then(r => r.data),
  execute: (file: File, key: string) => api.post<{ count: number }>("/payroll-imports/execute", upload(file), { headers: { "Idempotency-Key": key }, timeout: 120_000 }).then(r => r.data),
};
