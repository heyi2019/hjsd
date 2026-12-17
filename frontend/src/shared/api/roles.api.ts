import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type ManagedRole = { revision?: string; code: string; name: string; permissions: string[]; system: boolean; is_active?: boolean; user_count?: number };
export const rolesApi = {
  list: () => api.get<ManagedRole[]>("/roles", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  create: (payload: { name: string; permissions: string[] }) => api.post<ManagedRole>("/roles", payload).then((r) => r.data),
  update: (code: string, payload: { expected_revision?: string; name: string; permissions: string[] }) => api.put<ManagedRole>(`/roles/${code}`, payload).then((r) => r.data),
  setStatus: (code: string, is_active: boolean, expected_revision?: string) => api.patch<ManagedRole>(`/roles/${code}/status`, { is_active, expected_revision }).then((r) => r.data),
  remove: (code: string, revision?: string) => api.delete<{ ok: boolean }>(`/roles/${code}`, { headers: { "If-Match": revision } }).then((r) => r.data),
};
