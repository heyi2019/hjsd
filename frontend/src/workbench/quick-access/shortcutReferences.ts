import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { loadOptionSets } from "@/shared/lib/optionSets";

// 使用现有会话缓存与变更失效机制。建单的游戏和启用账户仍按打开时的最新数据读取。
export async function prepareShortcutReferences(ids: ReadonlySet<string>, valid: () => boolean) {
  const scopes = ["HS", "TH", "DG"].filter(id => ids.has(id));

  if (ids.has("deposit")) scopes.push("FUNDDEPOSIT");
  if (ids.has("studio")) scopes.push("STUDIOEXP");
  if (!scopes.length) return;
  const tasks: Array<() => Promise<unknown>> = [employeesApi.list, loadOptionSets];
  if (ids.has("studio") || ids.has("deposit")) tasks.push(poolsApi.list);
  for (const scope of scopes) {
    tasks.push(() => orderFormFieldsApi.list(scope, true), () => orderFormFieldsApi.listSectionLabels(scope));
  }

  // 给实际点击和首屏查询留出连接，慢请求不阻塞其他资料。
  async function worker() {
    while (valid()) {
      const task = tasks.shift();
      if (!task) return;
      try { await task(); } catch { /* 预取失败由实际表单按原流程重试。 */ }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}
