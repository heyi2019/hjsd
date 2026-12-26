/** 同时处理至多两项，按输入顺序返回；失效后不再调度剩余文件。 */
export async function mapEvidence<T, R>(
  items: readonly T[], signal: AbortSignal, process: (item: T) => Promise<R>,
): Promise<R[] | undefined> {
  const results: R[] = [];
  let cursor = 0;
  async function worker() {
    while (!signal.aborted && cursor < items.length) {
      const index = cursor++;
      try {
        results[index] = await process(items[index]);
      } catch (error) {
        cursor = items.length;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, items.length) }, worker));
  return signal.aborted ? undefined : results;
}
