import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { TrainingFeature } from "./aiTraining.api";
import type { CatalogDraft, CatalogKind } from "./gameCatalog.api";

export type LearningSource = TrainingFeature | "manual" | "ai";
export type LearningDraft = Pick<CatalogDraft, "kind" | "name" | "aliases" | "hero_id">;
export type LearningResult = { created: number; updated: number; unchanged: number };

export const gameLearningApi = {
  suggest: (game: number, kind: CatalogKind, hero_id: number | null, topic: string) =>
    api.post<LearningDraft[]>(`/game-types/${game}/catalog/suggestions`, { kind, hero_id, topic },
      { timeout: 75000 }).then(r => r.data),
  heroes: async (game: number) =>
    (await api.get<{ id: number; name: string }[]>(`/game-types/${game}/catalog/heroes`,
      { bypassCache: true } as CacheAwareRequestConfig)).data,
  learn: async (game: number, source: LearningSource, entries: LearningDraft[], request_id: string) =>
    (await api.post<LearningResult>(`/game-types/${game}/catalog/learn`, { source, entries, request_id })).data,
};
