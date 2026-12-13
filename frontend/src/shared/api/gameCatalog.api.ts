import { api } from "./client";

export type CatalogKind = "hero" | "skin" | "item";
export interface CatalogDraft {
  id?: number;
  revision: number;
  kind: CatalogKind;
  name: string;
  aliases: string[];
  hero_id: number | null;
}
export type CatalogEntry = CatalogDraft & { id: number; game_id: number };

export const gameCatalogApi = {
  list: (game: number) => api.get<CatalogEntry[]>(`/game-types/${game}/catalog`).then(r => r.data),
  save: (game: number, draft: CatalogDraft) =>
    api.post<CatalogEntry>(`/game-types/${game}/catalog`, draft).then(r => r.data),
};
