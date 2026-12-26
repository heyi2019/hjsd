import { formatHundredths as money } from "../../lib/money";
import { amount, type Entry } from "./ledger";

export function plan(b: Record<string, string>) {
  const principal = amount(b.sale_amount ?? b.principal), down = amount(b.down_payment ?? "0", true);
  const fee = amount(b.service_fee ?? "0", true), periods = Number(b.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 120 || down >= principal) throw new Error("请核对分期期数和首付");
  const n = BigInt(periods), total = principal - down + fee;
  const part = b.per_period == null ? (total + n - 1n) / n : amount(b.per_period);
  return { principal: money(principal), down_payment: money(down), service_fee: money(fee), periods,
    base_amount: money(principal - down), total_schedule_amount: money(total), per_period: money(part),
    last_period: money(total - part * (n - 1n)), per_period_service_fee: money((fee + n / 2n) / n),
    per_period_matches: b.per_period == null ? null : part * n >= principal - down && part * (n - 1n) <= total };
}

export function contract(e: Entry, principal: bigint, down: bigint, dates: string[], today: string, fee = 0n, installment?: bigint) {
  if (principal <= down || !dates.length || dates.some(d => !d)) throw new Error("请核对首付和分期计划");
  const total = principal + fee;
  const part = installment ?? (total - down) / BigInt(dates.length);
  if (part <= 0n || total - down <= part * BigInt(dates.length - 1)) throw new Error("请核对每期金额");
  const schedules = dates.map((due_on, i) => ({
    id: e.id * 100 + i, installment_id: e.id, period_no: i + 1, due_on, service_fee_rate: "0",
    due_amount: money(i === dates.length - 1 ? total - down - part * BigInt(i) : part),
    received_amount: "0.00", waived_amount: "0.00", status: "PENDING", display_status: "PENDING", available_actions: [],
  }));
  e.pending = true;
  e.soldOn = today;
  e.sale = down;
  e.price = principal;
  e.receipts = [{ value: down, date: today }];
  const data = {
    id: e.id, inst_no: "FQ" + String(e.id).padStart(5, "0"), order_id: e.id, revision: "1",
    contract_type: "STOCK_SALE", principal: money(principal),
    down_payment: money(down), service_fee: money(fee), periods: dates.length, per_period: money(part),
    per_period_service_fee: "0", total_receivable: money(total), paid_amount: money(down),
    remaining_receivable: money(total - down), status: "ACTIVE", display_status: "ACTIVE",
    schedules, dispositions: [], operation_operators: [], available_actions: ["pay"], last_payment_pool_id: 1,
  };
  const rest = (s: typeof schedules[number]) =>
    amount(s.due_amount) - amount(s.received_amount, true) - amount(s.waived_amount, true);
  // 延期后按到期日收款，同日保留期号顺序。
  const byDue = [...schedules].sort((a, b) => a.due_on.localeCompare(b.due_on) || a.period_no - b.period_no);
  function snapshot() {
    const asOf = new Date().toLocaleDateString("sv-SE");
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
      ...data, schedules: periods, display_status: overdue ? "OVERDUE" : data.status,
      is_overdue: overdue, overdue_remaining: overdue ? money(late) : null,
      overdue_days: overdue ? (Date.parse(asOf) - Date.parse(next.due_on)) / 86400000 : null,
      next_payment: next ? { period_no: next.period_no, due_on: next.due_on,
        remaining_amount: money(rest(next)), is_overdue: overdue } : null,
    };
  }
  function pay(value: bigint, date: string, period?: number) {
    const rows = byDue.filter(s => !period || s.period_no === period);
    if (period === 0 || value > rows.reduce((n, s) => n + rest(s), 0n)) throw new Error("请核对期次和剩余应收");
    let left = value;
    for (const row of rows) {
      const take = rest(row) < left ? rest(row) : left;
      row.received_amount = money(amount(row.received_amount, true) + take);
      left -= take;
      if (!rest(row)) row.status = row.display_status = "PAID";
      if (!left) break;
    }
    e.sale += value;
    e.receipts.push({ value, date });
    data.paid_amount = money(e.sale);
    data.remaining_receivable = money(total - e.sale);
    data.revision = String(e.receipts.length);
    if (!schedules.some(row => rest(row) > 0n)) {
      e.pending = false;
      e.soldOn = date;
      data.status = data.display_status = "SETTLED";
      data.available_actions = [];
    }
  }
  const followups: Record<string, unknown>[] = [];
  function history() {
    const receipts = e.receipts.map(row => ({ ...row }));
    return [...followups].reverse().map(row => {
      if (!row.promised_on) return row;
      const promised = amount(String(row.promised_amount));
      let remaining = promised;
      let late = false;
      const replacement = followups.find(item => item.rescheduled_from === row.id);
      for (const receipt of receipts.slice(Number(row.receiptIndex), replacement ? Number(replacement.receiptIndex) : undefined)) {
        if (!remaining || !receipt.value || receipt.date > today) continue;
        const used = remaining < receipt.value ? remaining : receipt.value;
        remaining -= used;
        receipt.value -= used;
        if (receipt.date > String(row.promised_on)) late = true;
      }
      if (replacement) return { ...row, fulfillment: {
        status: "已重新约期", paid: money(promised - remaining), remaining: "0.00", late: false,
      } };
      return { ...row, fulfillment: {
        status: !remaining ? "已履约" : today > String(row.promised_on) ? "已失约" : remaining < promised ? "部分履约" : "待履约",
        paid: money(promised - remaining), remaining: money(remaining), late: !remaining && late,
      } };
    }).reverse();
  }
  function availablePromise() {
    const reserved = history().reduce((sum, row) => {
      const state = row.fulfillment as { remaining: string } | null;
      return sum + (state ? amount(state.remaining, true) : 0n);
    }, 0n);
    const available = amount(data.remaining_receivable, true) - reserved;
    return available > 0n ? available : 0n;
  }
  return { get data() { return snapshot(); }, pay, e, followups, history, availablePromise };
}
