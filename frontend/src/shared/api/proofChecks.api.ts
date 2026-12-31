import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type ProofIssue = "mismatch" | "missing" | "duplicate" | "unreadable";
export type ProofAction = "notify" | "confirm";
export type ProofCheck = {
  flow_no: string; amount: string; occurred_on: string; pool_id: number; pool_name: string;
  ledger_type: "STUDIO" | "BUSINESS"; order_id: number | null; account_id: number | null; order_no: string | null;
  proof_amount: string | null; difference: string | null; issues: ProofIssue[];
  proof_files: { auxiliary?: boolean; id: number; file_name: string; amounts: string[] }[];
  version: string; scanned_at?: string | null; read_at?: string | null; notified: boolean; reviewed_by: string | null; reviewed_at: string | null; reason: string | null;
};
const path = "/reconciliations/proof-checks";
export const proofChecksApi = {
  list: (params: { reviewed: boolean; issue?: ProofIssue; flow_no?: string; limit: number; offset: number }, signal: AbortSignal) =>
    api.get<{ items: ProofCheck[]; total: number }>(path, { params, signal, bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  count: (signal: AbortSignal) =>
    api.get<{ total: number }>(path + "/count", { signal, bypassCache: true } as CacheAwareRequestConfig).then(r => r.data.total),
  markRead: (row: ProofCheck) =>
    api.post<{ read_at: string }>(path + "/" + encodeURIComponent(row.flow_no) + "/read", { version: row.version, reviewed: !!row.reviewed_at }).then(r => r.data.read_at),
  process: (row: ProofCheck, action: ProofAction, reason: string) =>
    api.post(path + "/" + encodeURIComponent(row.flow_no), { action, version: row.version, reason }).then(r => r.data),
};
