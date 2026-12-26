/** 先按登记顺序锁定本轮事件，再检查可退余额。不能跳过零元事件回退至上一轮。 */
export function latestPostedEvent<T extends { id: number; event_type: string; is_posted: boolean }>(
  events: readonly T[], type: "BUY" | "SELL",
): T | undefined {
  let latest: T | undefined;
  for (const event of events) {
    if (event.is_posted && event.event_type === type && (!latest || event.id > latest.id)) latest = event;
  }
  return latest;
}
