import type { Schedule } from "../../../shared/api/types/installments";
import { compareMoney, sumMoney } from "../../../shared/lib/money";

export function periodLabel(period: number) {
  return period === 0 ? "首付" : `第 ${period} 期`;
}

export function scheduleRemaining(schedule: Schedule) {
  // 旧响应和演示数据可能尚未包含逐期余额。
  if (schedule.remaining_amount != null) return schedule.remaining_amount;
  const remaining = sumMoney([schedule.due_amount, `-${schedule.received_amount}`, `-${schedule.waived_amount ?? "0"}`]);
  return compareMoney(remaining, "0") === 1 ? remaining : "0.00";
}
