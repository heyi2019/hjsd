/** 游客体验站公网入口：统一由 VITE_GUEST_ORIGIN 配置，未配置时回退当前站点同源。 */
const raw = import.meta.env.VITE_GUEST_ORIGIN
  || (typeof window === "undefined" ? "" : window.location.origin);

export const GUEST_ORIGIN = raw.replace(/\/+$/, "");
export const GUEST_EXPERIENCE_URL = `${GUEST_ORIGIN}/experience/`;
