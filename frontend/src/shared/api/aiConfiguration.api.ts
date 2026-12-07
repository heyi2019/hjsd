import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export interface AiConfiguration {
  provider: "deepseek";
  model: string;
  has_api_key: boolean;
}

export const aiConfigurationApi = {
  get: () => api.get<AiConfiguration>("/ai-configuration", { bypassCache: true } as CacheAwareRequestConfig).then((response) => response.data),
  save: (payload: { api_key?: string; model: string }) => api.put<AiConfiguration>("/ai-configuration", payload).then((response) => response.data),
  test: () => api.post<{ message: string }>("/ai-configuration/test", undefined, { timeout: 25_000 }).then((response) => response.data),
};
