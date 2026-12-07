import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type AiSearchConfiguration = { website_url: string };
export const aiSearchConfigurationApi = {
  get: () => api.get<AiSearchConfiguration>("/ai-search-configuration", { bypassCache: true } as CacheAwareRequestConfig).then((response) => response.data),
  save: (payload: AiSearchConfiguration) => api.put<AiSearchConfiguration>("/ai-search-configuration", payload).then((response) => response.data),
};
