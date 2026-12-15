/** 交换相邻项，保留原顺序供调用方校验并发修改。 */
export function moveAdjacent<T>(items: readonly T[], index: number, offset: -1 | 1): T[] | null {
  const target = index + offset;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return null;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
