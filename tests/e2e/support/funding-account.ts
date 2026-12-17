import { expect, type APIRequestContext } from "@playwright/test";

/** 用例建单显式选择启用账户，不依赖服务端代选。 */
export async function fundingAccount(request: APIRequestContext, base: string) {
  const response = await request.get(base + "/pools", { headers: { "X-Dev-User": "admin" } });
  expect(response.ok()).toBeTruthy();
  const pools: Array<{ id: number; status: string }> = await response.json();
  const active = pools.find(pool => pool.status === "ACTIVE");
  if (!active) throw new Error("测试库缺少启用的资金账户");
  return active.id;
}
