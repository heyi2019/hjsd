// 独立访客入口不能加载员工客户端、开发身份或业务缓存。
export type DemoOrder = [string, string, string, number, number, string, number?];
export type DemoSnapshot = { orders: DemoOrder[]; seconds: number };

export async function enterGuest(code: string, signal: AbortSignal): Promise<DemoSnapshot> {
  const response = await fetch(new URL("api/guest/preview", window.location.href), {
    method: "POST", credentials: "omit", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
  });
  if (response.status === 429) throw new Error("尝试过于频繁，请稍后再试");
  if ([403, 422].includes(response.status)) throw new Error("邀请码无效或已过期，请联系邀请人");
  if (!response.ok) throw new Error("体验服务暂不可用，请稍后再试");
  return response.json();
}
