import type { Pool } from "@/shared/api/types/finance";

/** 只给同名账户追加编号。展示名称不写回账户资料，表单始终提交原 id。 */
export function distinguishPools(pools: Pool[]) {
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const pool of pools) {
    const name = pool.name.trim();
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  return repeated.size ? pools.map(pool => repeated.has(pool.name.trim())
    ? { ...pool, name: `${pool.name}（${pool.code}）` } : pool) : pools;
}

export function poolOptions(pools: Pool[]) {
  return distinguishPools(pools).map(pool => ({ value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" }));
}
