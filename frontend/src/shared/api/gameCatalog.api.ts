import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type CatalogKind = "hero" | "skin" | "item" | "term";
export interface CatalogDraft {
  id?: number;
  revision: number;
  kind: CatalogKind;
  name: string;
  aliases: string[];
  hero_id: number | null;
  rarity?: string;
  value_grade?: string;
  is_active?: boolean;
}
export type CatalogEntry = CatalogDraft & { id: number; game_id: number; reference_images?: number[] };

export const gameCatalogApi = {
  list: (game: number) => api.get<CatalogEntry[]>(`/game-types/${game}/catalog`,
    { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  save: (game: number, draft: CatalogDraft) =>
    api.post<CatalogEntry>(`/game-types/${game}/catalog`, draft).then(r => r.data),
  upload: (entry: number, file: File) =>
    api.post<{ id: number }>(`/attachments/game-catalog/${entry}/image`, file, {
      params: { file_name: file.name },
      headers: { "Content-Type": file.type || "application/octet-stream" },
    }).then(r => r.data.id),
  image: (id: number, signal?: AbortSignal) => api.get<Blob>(`/attachments/${id}/download`,
    { responseType: "blob", bypassCache: true, signal } as CacheAwareRequestConfig).then(r => r.data),
  removeImage: (id: number) => api.delete(`/attachments/${id}`),
};
