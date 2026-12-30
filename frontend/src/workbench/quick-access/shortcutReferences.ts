import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { captureReadScope } from "@/shared/api/client";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { loadOptionSets } from "@/shared/lib/options/optionSets";

let recentlyPrepared: ((key: string) => boolean) | undefined;

// 使用现有会话缓存与变更失效机制。建单的游戏和启用账户仍按打开时的最新数据读取。
export async function prepareShortcutReferences(ids: ReadonlySet<string>, valid: () => boolean) {
  const scopes = ["HS", "TH", "DG"].filter(id => ids.has(id));

  if (ids.has("deposit")) scopes.push("FUNDDEPOSIT");
  if (ids.has("studio")) scopes.push("STUDIOEXP");
  if (!scopes.length || !valid()) return;
  // 仅限制回访时的后台预热。实际打开仍按原缓存期限读，写入或切换身份后重新预热。
  const key = scopes.join(",");
  if (recentlyPrepared?.(key)) return;
  const current = captureReadScope();
  let failed = false;
  const tasks: Array<() => Promise<unknown>> = [employeesApi.list, loadOptionSets];
  if (ids.has("studio") || ids.has("deposit")) tasks.push(poolsApi.list);
  tasks.push(() => orderFormFieldsApi.preloadShortcuts(scopes));

  // 给实际点击和首屏查询留出连接，慢请求不阻塞其他资料。
  async function worker() {
    while (valid()) {
      const task = tasks.shift();
      if (!task) return;
      try { await task(); } catch { failed = true; }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (!failed && valid() && current()) {
    const until = performance.now() + 30_000;
    recentlyPrepared = target => target === key && performance.now() < until && current();
  }
}
