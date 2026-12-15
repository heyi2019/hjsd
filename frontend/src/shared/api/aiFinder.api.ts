import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export interface AiFinderFilters {
  game: string | null;
  platform: string | null;
  region: string | null;
  price_min: number | null;
  price_max: number | null;
  keywords: string[];
  exclude_keywords: string[];
}

export interface AiFinderSample { id: string; requirement: string; expected: AiFinderFilters; version: number; purpose: "train" | "validation" | "test" | "eval"; status?: "legacy" | "pending" | "approved" | "rejected" }
export interface AiFinderEvaluation {
  sample_id: string; success: boolean; elapsed_ms: number; expected: AiFinderFilters;
  actual: AiFinderFilters | null; fields: Partial<Record<keyof AiFinderFilters, boolean>>; notice: string | null;
  status?: "success" | "model_failed" | "stale"; sample_version?: number;
  purpose?: "validation" | "test"; whole_match?: boolean | null; model_signature?: string | null;
}

export interface AiFinderMatch {
  match_score: number | null;
  matched_conditions: string[];
  missed_conditions: string[];
  unverified_conditions?: string[];
}

interface AiFinderPriceBasis {
  area: string;
  server: string;
  identity: string;
}

export interface AiFinderItem extends AiFinderMatch {
  preferences?: string[];
  price_basis?: AiFinderPriceBasis | null;
  id: number;
  title: string;
  price: string;
  sub_title: string;
  skin_count?: number | null;
  image: string | null;
  source_url: string;
}

export interface AiFinderResult {
  filters: AiFinderFilters;
  items: AiFinderItem[];
  scanned: number;
  matched: number;
  ai_parsed: boolean;
  notice: string | null;
}

export interface AiFinderProperty { name: string; value: string }

export interface AiFinderCollection {
  name: string;
  owned: number;
  total: number;
  complete: boolean | null;
  terms: string[];
}

export interface AiFinderDetail {
  verification: AiFinderMatch;
  price_basis?: AiFinderPriceBasis | null;
  collections?: AiFinderCollection[];
  id: number;
  game: string;
  area: string;
  server: string;
  price: string;
  status: string;
  title: string;
  description: string;
  cover: string | null;
  screenshots: string[];
  properties: AiFinderProperty[];
  safety: AiFinderProperty[];
  listed_at: string | null;
  source_url: string;
}

export const aiFinderApi = {
  samples: {
    suggest: (requirement: string) => api.post<{ filters: AiFinderFilters }>("/ai-finder/samples/suggest", { requirement }, { timeout: 70_000 }).then((r) => r.data.filters),
    list: () => api.get<{ items: AiFinderSample[] }>("/ai-finder/samples", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data.items),
    create: (value: Pick<AiFinderSample, "requirement" | "expected" | "purpose">) => api.post<AiFinderSample>("/ai-finder/samples", value).then((r) => r.data),
    update: (sample: AiFinderSample) => api.put<AiFinderSample>(`/ai-finder/samples/${sample.id}`, { requirement: sample.requirement, expected: sample.expected, purpose: sample.purpose, version: sample.version }).then((r) => r.data),
    remove: (sample: AiFinderSample) => api.delete(`/ai-finder/samples/${sample.id}`, { params: { version: sample.version } }),
    review: (id: string, version: number, decision: "approved" | "rejected") => api.post<AiFinderSample>(`/ai-finder/samples/${id}/review`, { version, decision }).then((r) => r.data),
    evaluate: (id: string, version?: number) => api.post<AiFinderEvaluation>(`/ai-finder/samples/${id}/evaluate`, {}, { timeout: 70_000, params: version == null ? undefined : { version } }).then((r) => r.data),
  },
  search: (requirement: string, limit = 20, filters?: AiFinderFilters) =>
    api.post<AiFinderResult>(
      "/ai-finder/search",
      { requirement, limit, filters },
      { timeout: 60_000 },
    ).then((response) => response.data),
  detail: (id: number, conditions: Required<Omit<AiFinderMatch, "match_score">>) =>
    api.post<AiFinderDetail>(`/ai-finder/detail/${id}/verify`, conditions, { timeout: 30_000 }).then((response) => response.data),
};
