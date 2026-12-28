// 仅保存当前标签页最近一组只读计数。业务记录、金额、令牌都不进入快照。
const storageKey = "erp.session-counts.v1";
const lifetime = 30_000;

export function clearSessionCounts() {
  try { sessionStorage.removeItem(storageKey); } catch { /* 禁用存储时只读网络 */ }
}

export function saveSessionCounts(scope: string, counts: readonly (number | null)[]) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ scope, counts, saved: Date.now() }));
  } catch { clearSessionCounts(); }
}

export function readSessionCounts(scope: string): (number | null)[] | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return;
    const { scope: key, saved, counts } = JSON.parse(raw);
    const age = Date.now() - saved;
    if (scope === key && Number.isSafeInteger(saved) && age >= 0 && age < lifetime && Array.isArray(counts)
      && counts.every(value => value === null || (Number.isSafeInteger(value) && value >= 0))) return counts;
  } catch { /* 损坏的快照不影响实时请求 */ }
  clearSessionCounts();
}
