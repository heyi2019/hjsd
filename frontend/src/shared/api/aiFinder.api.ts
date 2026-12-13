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

export interface AiFinderItem {
  id: number;
  title: string;
  price: string;
  sub_title: string;
  skin_count?: number | null;
  image: string | null;
  source_url: string;
  match_score: number | null;
  matched_conditions: string[];
  missed_conditions: string[];
  unverified_conditions?: string[];
}

export interface AiFinderResult {
  filters: AiFinderFilters;
  items: AiFinderItem[];
  scanned: number;
  matched: number;
  ai_parsed: boolean;
  notice: string | null;
}

export interface AiFinderGlossaryEntry {
  alias: string;
  canonical: string;
  game: string;
  type: string;
  hero?: string;
}

export interface AiFinderGlossaryCandidate extends AiFinderGlossaryEntry {
  hits: number;
}

export interface AiFinderSupplementResult {
  entries: AiFinderGlossaryEntry[];
  added: number;
  skipped: number;
}

export interface AiFinderSupplementPreview { proposed: AiFinderGlossaryEntry[]; skipped: number }

export interface AiFinderProperty { name: string; value: string }

export interface AiFinderCollection {
  name: string;
  owned: number;
  total: number;
  complete: boolean | null;
  terms: string[];
}

export interface AiFinderDetail {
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
  detail: (id: number) =>
    api.get<AiFinderDetail>(`/ai-finder/detail/${id}`, { timeout: 30_000 }).then((response) => response.data),
  glossary: {
    get: () => api.get<{ entries: AiFinderGlossaryEntry[] }>("/ai-finder/glossary", { bypassCache: true } as CacheAwareRequestConfig)
      .then((response) => response.data.entries),
    save: (entries: AiFinderGlossaryEntry[]) => api.put<{ entries: AiFinderGlossaryEntry[] }>("/ai-finder/glossary", { entries })
      .then((response) => response.data.entries),
    supplement: (game: string, scope: "subject" | "skin" = "subject", hero = "", limit = 10) =>
      api.post<AiFinderSupplementPreview>(
        "/ai-finder/glossary/supplement", { game, scope, hero, limit }, { timeout: 90_000 },
      ).then((response) => response.data),
    confirmSupplement: (game: string, scope: "subject" | "skin", hero: string, entries: AiFinderGlossaryEntry[]) =>
      api.post<AiFinderSupplementResult>("/ai-finder/glossary/supplement/confirm", { game, scope, hero, entries }).then((response) => response.data),
    candidates: {
      list: () => api.get<{ candidates: AiFinderGlossaryCandidate[] }>(
        "/ai-finder/glossary/candidates", { bypassCache: true } as CacheAwareRequestConfig,
      ).then((response) => response.data.candidates),
      suggest: (entry: AiFinderGlossaryEntry) => api.post("/ai-finder/glossary/candidates", entry),
      accept: (entry: Pick<AiFinderGlossaryEntry, "alias" | "game">) =>
        api.post<{ entries: AiFinderGlossaryEntry[] }>("/ai-finder/glossary/candidates/accept", entry)
          .then((response) => response.data.entries),
      dismiss: (entry: Pick<AiFinderGlossaryEntry, "alias" | "game">) =>
        api.post<{ candidates: AiFinderGlossaryCandidate[] }>("/ai-finder/glossary/candidates/dismiss", entry)
          .then((response) => response.data.candidates),
    },
  },
};
