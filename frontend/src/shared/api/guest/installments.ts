import { validInstallmentPeriods } from "../types/installments";
import { today as localToday } from "../../lib/format";
import { installmentFollowups } from "./installmentFollowups";
import { formatHundredths as money } from "../../lib/money";
import { amount, type Entry } from "./ledger";

export function plan(b: Record<string, string>) {
  const principal = amount(b.sale_amount ?? b.principal), down = amount(b.down_payment ?? "0", true);
  const fee = amount(b.service_fee ?? "0", true);
  const periods: unknown = b.periods;
  if (typeof periods !== "number" || !validInstallmentPeriods(periods)
    || !validInstallmentPeriods(periods + Number(down > 0n)) || down >= principal) throw new Error("请核对分期期数和首付");
  const n = BigInt(periods), total = principal - down + fee;
  const part = b.per_period == null ? (total + n - 1n) / n : amount(b.per_period);
  const last = total - part * (n - 1n);
  if (last <= 0n) throw new Error("每期金额过高，最后一期金额必须大于 0");
  return { principal: money(principal), down_payment: money(down), service_fee: money(fee), periods,
    base_amount: money(principal - down), total_schedule_amount: money(total), per_period: money(part),
    last_period: money(last), per_period_service_fee: money((fee + n / 2n) / n),
    per_period_matches: b.per_period == null ? null : part * n >= principal - down };
}

function checkDate(value: unknown, label: string) {
  const timestamp = typeof value === "string" && !value.startsWith("0000") ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new Error(`请核对${label}`);
  }
}

export function contract(e: Entry, principal: bigint, down: bigint, dates: string[], soldOn: string, fee = 0n, installment?: bigint, perPeriodFee = 0n) {
  if (principal <= down || !dates.length) throw new Error("请核对首付和分期计划");
  checkDate(soldOn, "分期售出日期");
  if (soldOn > localToday()) throw new Error("分期售出日期不能晚于今天");
  dates.forEach((due, index) => {
    const label = `第 ${index + 1 + Number(down > 0n)} 期到期日`;
    checkDate(due, label);
    if (due < soldOn) throw new Error(`${label}不能早于售出日期`);
  });
  const n = BigInt(dates.length);
  const feeDelta = perPeriodFee * n - fee;
  if (perPeriodFee > 0n && (feeDelta > n || feeDelta < -n)) throw new Error("每期服务费与总额不一致");
  const total = principal + fee;
  const part = installment ?? (total - down) / n;
  if (part <= 0n || total - down <= part * BigInt(dates.length - 1)) throw new Error("请核对每期金额");
  const schedules = dates.map((due_on, i) => ({
    id: e.id * 1000 + i + 1, installment_id: e.id, period_no: i + 1, due_on, service_fee_rate: "0",
    due_amount: money(i === dates.length - 1 ? total - down - part * BigInt(i) : part),
    received_amount: "0.00", waived_amount: "0.00", status: "PENDING", display_status: "PENDING", available_actions: [],
  }));
  if (down > 0n) schedules.unshift({
    id: e.id * 1000, installment_id: e.id, period_no: 0, due_on: soldOn, service_fee_rate: "0",
    due_amount: money(down), received_amount: money(down), waived_amount: "0.00",
    status: "PAID", display_status: "PAID", available_actions: [],
  });
  e.pending = true;
  e.soldOn = soldOn;
  e.sale = down;
  e.price = principal;
  e.receipts = down > 0n ? [{ value: down, date: soldOn }] : [];
  const data = {
    id: e.id, inst_no: "FQ" + String(e.id).padStart(5, "0"), order_id: e.id, revision: "1",
    contract_type: "STOCK_SALE", principal: money(principal),
    down_payment: money(down), service_fee: money(fee), periods: dates.length, per_period: money(part),
    per_period_service_fee: money(perPeriodFee), total_receivable: money(total), paid_amount: money(down),
    remaining_receivable: money(total - down), status: down > 0n ? "ACTIVE" : "PENDING",
    first_due_on: dates[0], schedules, dispositions: [], operation_operators: [], available_actions: ["pay"],
  };
  const rest = (s: typeof schedules[number]) =>
    amount(s.due_amount) - amount(s.received_amount, true) - amount(s.waived_amount, true);
  // 延期后按到期日收款，同日保留期号顺序。
  const byDue = [...schedules].sort((a, b) => a.due_on.localeCompare(b.due_on) || a.period_no - b.period_no);
  function snapshot() {
    const asOf = localToday();
    const next = byDue.find(row => rest(row) > 0n);
    const overdue = next != null && next.due_on < asOf;
    let late = 0n;
    const periods = schedules.map(row => {
      const balance = rest(row);
      const past = balance > 0n && row.due_on < asOf;
      if (past) late += balance;
      return { ...row, remaining_amount: money(balance), display_status: past ? "OVERDUE" : row.status };
    });
    return {
      ...data, schedules: periods, display_status: overdue ? "OVERDUE" : data.status === "PENDING" ? "ACTIVE" : data.status,
      last_payment_pool_id: e.receipts.length ? 1 : null,
      is_overdue: overdue, overdue_remaining: overdue ? money(late) : null,
      overdue_days: overdue ? (Date.parse(asOf) - Date.parse(next.due_on)) / 86400000 : null,
      next_payment: next ? { period_no: next.period_no, due_on: next.due_on,
        remaining_amount: money(rest(next)), is_overdue: overdue } : null,
    };
  }
  function pay(value: bigint, date: string, period?: number) {
    checkDate(date, "收款日期");
    if (date < e.soldOn) throw new Error("收款日期不能早于分期售出日期");
    if (date > localToday()) throw new Error("收款日期不能晚于今天");
    // 单笔收款只核销一期，未指定时与下一期提醒使用相同的到期顺序。
    const row = byDue.find(s => period == null ? rest(s) > 0n : s.period_no === period);
    if (!row || value > rest(row)) throw new Error("请核对期次和剩余应收");
    row.received_amount = money(amount(row.received_amount, true) + value);
    row.status = row.display_status = rest(row) > 0n ? "PARTIAL" : "PAID";
    e.sale += value;
    e.receipts.push({ value, date });
    data.paid_amount = money(e.sale);
    data.remaining_receivable = money(total - e.sale);
    data.revision = String(Number(data.revision) + 1);
    data.status = "ACTIVE";
    if (!schedules.some(row => rest(row) > 0n)) {
      e.pending = false;
      data.status = "SETTLED";
      data.available_actions = [];
    }
  }
  return { get data() { return snapshot(); }, pay, e, ...installmentFollowups(e, total) };
}
