import { api, API_BASE } from "./client";

export type Branding = { name: string; logo: string | null };
export const DEFAULT_BRANDING: Branding = { name: "宜游轩 ERP", logo: null };
const path = "/settings/branding";
const digestPattern = /^[0-9a-f]{64}$/;

export const brandingManifestUrl = () => API_BASE + path + "/manifest.webmanifest";
export const logoUrl = (digest: string) => API_BASE + path + "/logo/" + encodeURIComponent(digest);

export function validateBranding(value: Branding): Branding {
  if (!value || typeof value.name !== "string" || !value.name.trim() || Array.from(value.name).length > 32
    || /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(value.name)
    || (value.logo !== null && (typeof value.logo !== "string" || !digestPattern.test(value.logo)))) {
    throw new Error("系统名称或 Logo 配置无效，请重新加载");
  }
  return { name: value.name.trim(), logo: value.logo };
}

export const brandingApi = {
  async read(signal?: AbortSignal) {
    // 登录前也要读取，独立于员工身份和工作室请求头。
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = window.setTimeout(abort, 15_000);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await fetch(API_BASE + path, {
        cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal,
      });
      if (!response.ok) throw new Error("读取系统名称与 Logo 失败");
      return validateBranding(await response.json());
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  },
  async save(name: string, expected: Branding, logo?: string | null) {
    const { data } = await api.put<Branding>(path, { name, expected, logo });
    return validateBranding(data);
  },
};
