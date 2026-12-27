import type { Installment, Schedule } from "../../../shared/api/types/installments";
import { compareMoney, sumMoney } from "../../../shared/lib/money";
import { downPaymentPeriods } from "../../shared/sale/installmentSchedule";

export function displayPeriod(period: number, down: string | undefined) {
  return period + downPaymentPeriods(down);
}

export function periodLabel(period: number, down: string | undefined) {
  return period === 0 ? "第 1 期（首付）" : `第 ${displayPeriod(period, down)} 期`;
}

export function scheduleRemaining(schedule: Schedule) {
  // 旧响应和演示数据可能尚未包含逐期余额。
  if (schedule.remaining_amount != null) return schedule.remaining_amount;
  const remaining = sumMoney([schedule.due_amount, `-${schedule.received_amount}`, `-${schedule.waived_amount ?? "0"}`]);
  return compareMoney(remaining, "0") === 1 ? remaining : "0.00";
}

export function unpaidPeriods(contract: Installment | null) {
  if (!contract || compareMoney(contract.remaining_receivable, "0") !== 1) return [];
  const periods = [];
  for (const row of contract.schedules) {
    const amount = scheduleRemaining(row);
    if (compareMoney(amount, "0") === 1) periods.push({ period: row.period_no, due: row.due_on, amount });
  }
  return periods;
}

// 回收时重算全部坏账，不能再扣旧坏账或库存回收成本。
export function recoveryBadDebt(contract: Installment | null) {
  if (!contract) return "0.00";
  const unpaid = sumMoney([contract.total_receivable, `-${contract.paid_amount}`]);
  return compareMoney(unpaid, "0") === 1 ? unpaid : "0.00";
}
