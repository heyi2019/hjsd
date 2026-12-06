/** 校验分页外壳，避免异常响应被误当作空列表或有效数据。 */
export function assertPageResponse(value: unknown, message = "列表数据不完整，请重新加载"): asserts value is { items: unknown[]; total: number } {
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)
    || !("total" in value) || !Number.isSafeInteger(value.total) || Number(value.total) < 0) {
    throw new Error(message);
  }
}
