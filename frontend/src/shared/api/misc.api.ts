import { api, peekFreshGet } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import { notifyReferenceDataChanged } from "../state/referenceDataEvents";
import type { DocumentSequence } from "./types/common";
import type { GameTypeOption } from "./types/org";

function gameTypesChanged<T>(value: T): T {
  notifyReferenceDataChanged("gameTypes");
  return value;
}

type GameIconPayload = { icon_change?: { expected: string | null; image: string | null } };

export const gameTypesApi = {
  list: (params?: { include_inactive?: boolean; include_catalog_total?: boolean }, options?: { fresh?: boolean }) => {
    const config: CacheAwareRequestConfig = { params, ...(options?.fresh ? { refreshCache: true } : {}) };
    return api.get<GameTypeOption[]>("/game-types", config).then((r) => r.data);
  },
  reorder: (ids: number[], expected_ids: number[]) => api.put<GameTypeOption[]>("/game-types/order", { ids, expected_ids }).then((r) => gameTypesChanged(r.data)),
  create: (payload: GameIconPayload & { name: string; sort_order?: number; is_default?: boolean; channel_regions?: Array<{ value?: string; label: string }> }) =>
    api.post<GameTypeOption>("/game-types", payload).then((r) => gameTypesChanged(r.data)),
  update: (id: number, payload: GameIconPayload & { expected: { name: string; sort_order: number; channel_regions: Array<{ value: string; label: string }> }; name?: string; sort_order?: number; channel_regions?: Array<{ value?: string; label: string }> }) =>
    api.patch<GameTypeOption>(`/game-types/${id}`, payload).then((r) => gameTypesChanged(r.data)),
  setActive: (id: number, active: boolean) =>
    api.patch<GameTypeOption>(`/game-types/${id}/active?active=${active}`).then((r) => gameTypesChanged(r.data)),
  setDefault: (id: number, isDefault: boolean) =>
    api.patch<GameTypeOption>(`/game-types/${id}/default?is_default=${isDefault}`).then((r) => gameTypesChanged(r.data)),
  remove: (id: number) => api.delete(`/game-types/${id}`).then(gameTypesChanged),
};

export const sequencesApi = {
  peek: () => {
    const cached = peekFreshGet("/sequences");
    return Array.isArray(cached) ? cached as DocumentSequence[] : undefined;
  },
  list: () => api.get<DocumentSequence[]>("/sequences").then(r => r.data),
};
