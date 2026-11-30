/** 仅对支持幂等的写接口设置请求头，键由操作草稿持有。 */
export function idempotencyConfig(key: string) {
  if (!key?.trim()) throw new Error("缺少操作草稿键");
  return { headers: { "Idempotency-Key": key } };
}
