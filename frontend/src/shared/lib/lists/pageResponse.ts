/** 校验分页外壳，避免异常响应被误当作空列表或有效数据。 */
export function assertPageResponse(value: unknown, message = "列表数据不完整，请重新加载"): asserts value is { items: unknown[]; total: number } {
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)
    || !("total" in value) || !Number.isSafeInteger(value.total) || Number(value.total) < 0) {
    throw new Error(message);
  }
}

/** 分组可省略没有记录的类型，但已返回的数量必须是非负整数。 */
export function isValidFacetCounts(total: number, counts: Record<string, number>): boolean {
  return Number.isSafeInteger(total) && total >= 0
    && counts != null && typeof counts === "object" && !Array.isArray(counts)
    && Object.values(counts).every(count => Number.isSafeInteger(count) && count >= 0);
}
