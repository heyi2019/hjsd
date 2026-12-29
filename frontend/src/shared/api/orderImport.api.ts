import { api, captureApiSession, normalizeError } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";

export type ImportSection = "details" | "events" | "cashflows" | "rebates";
export type ExistingOrderAction = "skip" | "update" | "inventory";

export type EditKey = number | `details:${number}` | `events:${number}` | `cashflows:${number}` | `rebates:${number}`;
export type ImportEdits = Record<EditKey, Record<string, string>>;

export interface ImportRow {
  edit_index?: number;
  values?: Record<string, string>;
  sheet: string;
  row: number;
  order_no: string;
  stock_no?: string | null;
  action: "create" | "update" | "inventory" | "skip" | "error";
  errors: string[];
  warnings: string[];
}

export interface EditableDetail {
  sheet: string;
  row: number;
  edit_index: number;
  values: Record<string, string>;
}

export interface EditableEvent extends EditableDetail {
  order_no: string;
  event_no: string;
  action: string;
  amount: string;
}

export interface EditableFinance extends EditableDetail {
  order_no: string;
  number: string;
  kind: string;
  amount: string;
  pool_code: string;
}

export interface ImportPreview {
  workbook_ref?: string;
  editable_cashflows?: EditableFinance[];
  editable_rebates?: EditableFinance[];
  editable_events?: EditableEvent[];
  editable_details?: EditableDetail[];
  choices?: Record<string, string[]>;
  revision?: string;
  numbering_token?: string | null;
  rows: ImportRow[];
  available_sections: Record<string, number>;
  selected_sections: ImportSection[];
  detail_errors: { sheet: string; row?: number; message: string }[];
}

export interface ImportResult {
  batch_id: number;
  created: number;
  updated: number;
  skipped: number;
  inventories_created: number;
  events_created: number;
  events_matched: number;
  cashflows_created: number;
  cashflows_matched: number;
  cashflows_renumbered: { source: string; current: string }[];
  rebates_created: number;
  rebates_updated: number;
}

export interface ImportHistoryFilters {
  file_name?: string;
  actor?: string;
  from_date?: string;
  to_date?: string;
}

export interface ImportHistory {
  id: number;
  file_name: string;
  actor: string;
  actor_display_name?: string | null;
  imported_at: string;
  created: number;
  updated: number;
  skipped: number;
  inventories_created: number;
  status: "imported" | "reverted";
  reversible: boolean;
  reason: string | null;
}

function importForm(file: File | string, existing: ExistingOrderAction, sections: ImportSection[], edits: ImportEdits, numberingToken?: string | null, mapping?: string, poolId?: number): FormData {
  const form = new FormData();
  if (typeof file === "string") form.append("workbook_ref", file);
  else {
    form.append("file", file);
    if (numberingToken === undefined) form.append("reuse_workbook", "true");
  }
  if (poolId != null) form.append("pool_id", String(poolId));
  if (mapping) form.append("mapping", mapping);
  if (Object.keys(edits).length) form.append("edits", JSON.stringify(edits));
  if (numberingToken === undefined) form.append("editable", "true");
  if (numberingToken) form.append("numbering_token", numberingToken);
  form.append("existing", existing);
  for (const section of sections) form.append("sections", section);
  return form;
}

export const orderImportApi = {
  history: (params: ImportHistoryFilters & { limit: number; offset: number }) =>
    api.get<PageResponse<ImportHistory>>("/order-imports/history", { params }).then((response) => response.data),
  revert: (id: number) => api.post<ImportHistory>(`/order-imports/history/${id}/revert`).then((response) => response.data),
  template: (sections: ImportSection[], mapping?: string) => {
    const config: CacheAwareRequestConfig = {
      params: { sections, ...(mapping ? { mapping } : {}) }, paramsSerializer: { indexes: null }, responseType: "blob", bypassCache: true,
    };
    return api.get<Blob>("/order-imports/template.xlsx", config).then((response) => response.data);
  },
  preview: (file: File | string, existing: ExistingOrderAction, sections: ImportSection[], edits: ImportEdits = {}, mapping?: string, poolId?: number) =>
    api.post<ImportPreview>("/order-imports/preview", importForm(file, existing, sections, edits, undefined, mapping, poolId), { readOnlyPost: true } as CacheAwareRequestConfig).then((response) => response.data),
  execute: async (file: File, existing: ExistingOrderAction, sections: ImportSection[], numberingToken?: string | null, edits: ImportEdits = {}, mapping?: string, poolId?: number, revision?: string, key?: string) => {
    const form = importForm(file, existing, sections, edits, numberingToken ?? null, mapping, poolId);
    if (revision) form.append("expected_revision", revision);
    const config = { timeout: 120_000, headers: key ? { "Idempotency-Key": key } : undefined };
    const sameSession = captureApiSession();
    try {
      return (await api.post<ImportResult>("/order-imports/execute", form, config)).data;
    } catch (error) {
      if (!key || !sameSession() || normalizeError(error).code !== "WRITE_RESULT_UNKNOWN") throw error;
      const result = await api.post<ImportResult | null>("/order-imports/execute/confirmation", form,
        { ...config, readOnlyPost: true } as CacheAwareRequestConfig).catch(() => null);
      if (!sameSession() || !result?.data?.batch_id) throw error;
      return result.data;
    }
  },
};
