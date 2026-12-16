import { API_BASE } from "./client";
import { dayPeriods, dayScheduleError, defaultDaySchedule, type DayPeriod } from "../lib/daySchedule";

const backgroundPath = "/workbench/login-background";
const digestPattern = /^[0-9a-f]{64}$/;

// 登录背景与当前账号无关。无凭据读取也不会触发业务客户端的登录失效处理。
async function fetchBackground(path: string, signal?: AbortSignal) {
  const response = await fetch(`${API_BASE}${backgroundPath}${path}`, {
    credentials: "omit", cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok) throw new Error("无法读取登录背景");
  return response;
}

export const loginBackgroundApi = {
  async schedule(signal: AbortSignal) {
    const response = await fetchBackground("", signal);
    const payload = await response.json() as { schedule?: Partial<Record<DayPeriod, { start?: unknown; image?: unknown }>> } | null;
    const schedule = { ...defaultDaySchedule };
    for (const { id } of dayPeriods) {
      const { start, image } = payload?.schedule?.[id] ?? {};
      if (typeof start !== "string" || (image != null && (typeof image !== "string" || !digestPattern.test(image)))) {
        throw new Error("登录背景配置无效");
      }
      schedule[id] = { ...defaultDaySchedule[id], start, ...(typeof image === "string" && { image }) };
    }
    if (dayScheduleError(schedule)) throw new Error("登录背景配置无效");
    return schedule;
  },

  async image(period: DayPeriod, digest: string, signal?: AbortSignal) {
    if (!digestPattern.test(digest)) throw new Error("登录背景图片标识无效");
    const response = await fetchBackground(`/images/${period}/${digest}`, signal);
    const image = await response.blob();
    if (image.type !== "image/webp" || !image.size) throw new Error("登录背景图片无效");
    return image;
  },
};
