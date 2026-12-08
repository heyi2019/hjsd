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

export interface AiFinderItem {
  id: number;
  title: string;
  price: string;
  sub_title: string;
  image: string | null;
  source_url: string;
  match_score: number;
  matched_conditions: string[];
  missed_conditions: string[];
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
}

export interface AiFinderProperty { name: string; value: string }

export interface AiFinderDetail {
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
  search: (requirement: string, limit = 20) =>
    api.post<AiFinderResult>(
      "/ai-finder/search",
      { requirement, limit },
      { timeout: 60_000 },
    ).then((response) => response.data),
  detail: (id: number) =>
    api.get<AiFinderDetail>(`/ai-finder/detail/${id}`, { timeout: 30_000 }).then((response) => response.data),
  glossary: {
    get: () => api.get<{ entries: AiFinderGlossaryEntry[] }>("/ai-finder/glossary", { bypassCache: true } as CacheAwareRequestConfig)
      .then((response) => response.data.entries),
    save: (entries: AiFinderGlossaryEntry[]) => api.put<{ entries: AiFinderGlossaryEntry[] }>("/ai-finder/glossary", { entries })
      .then((response) => response.data.entries),
  },
};
