import { formatHundredths as money, hundredths, sumMoney } from "../../lib/money";
import type { Deposit, Reconciliation } from "../types/finance";
import { amount, income, type Entry } from "./ledger";
import { contract, plan } from "./installments";
import { pool } from "./references";

type Input = Record<string, string>;
export function finance(entries: Entry[], today: string) {
  const deposits: Deposit[] = [];
  const checks: Reconciliation[] = [];
  const contracts: ReturnType<typeof contract>[] = [];
  const movements: ReturnType<typeof movement>[] = [];
  let adjustment = 0n;
  let sequence = 0;
  let flowNumber = 0;
  function movement(category: string, value: bigint, date: string, ledger_type: string, source_id: number) {
    const id = 1000000 + flowNumber++;
    const deposit = category.startsWith("DEPOSIT");
    return { id, flow_no: (value > 0n ? "SR" : "ZC") + (50000 + flowNumber), category, ledger_type, pool_id: 1,
      pool_name: pool.name, source_id, created_by: "guest", direction: value > 0n ? "IN" : "OUT",
      accounting_attribute: deposit ? "DEPOSIT" : value > 0n ? "SELF_REVENUE" : "OPERATING_EXPENSE",
      amount: money(value > 0n ? value : -value), occurred_on: date, occurred_at: date + "T12:00:00",
      created_at: date + "T12:00:00", source_type: deposit ? category : "MANUAL", is_reversed: false,
      note: deposit ? "模拟押金" : "模拟工作室收支", order_no: "", order_id: null };
  }
  function heldToday(row: Deposit) {
    if (row.paid_on > today) return 0n;
    return (row.action_history ?? []).reduce((held, action) =>
      action.action !== "HOLD" && action.occurred_on > today ? held + amount(action.amount) : held,
    amount(row.remaining_amount, true));
  }
  function totals() {
    let incoming = 0n, outgoing = 0n, occupied = 0n, held = 0n;
    for (const e of entries) {
      incoming += income(e);
      outgoing += e.buy;
      if (!e.soldOn) held += e.buy - income(e);
      if (e.pending && e.buy > income(e)) occupied += e.buy - income(e);
    }
    for (const m of movements) {
      if (m.direction === "IN") incoming += amount(m.amount);
      else outgoing += amount(m.amount);
    }
    const deposit = deposits.reduce((n, d) => n + heldToday(d), 0n);
    const balance = 100000000n + incoming - outgoing + adjustment;
    return { incoming, outgoing, occupied, held, deposit, balance, adjustment };
  }
  function updateRebate(path: string, b: Input) {
    const row = entries.flatMap(e => e.rebates).find(r => path === "rebates/" + r.id);
    if (!row) return undefined;
    if (b.expected_revision && b.expected_revision !== row.revision) throw new Error("请刷新返点");
    if (b.amount != null) row.amount = money(amount(b.amount));
    if (b.collected_at) {
      row.collected_at = b.collected_at;
      row.collected_on = b.collected_at.slice(0, 10);
    }
    row.revision = String(Number(row.revision) + 1);
    return row;
  }
  function write(path: string, b: Input) {
    const followup = /^installments\/(\d+)\/followups$/.exec(path);
    if (followup) {
      const c = contracts.find(item => item.data.id === Number(followup[1]));
      if (!c || !["ACTIVE", "OVERDUE"].includes(c.data.status)) throw new Error("合约当前无法跟进");
      if (b.result === "承诺还款" && (!b.promised_on || b.promised_on < today ||
          amount(b.promised_amount) > amount(c.data.remaining_receivable))) throw new Error("请核对承诺日期和金额");
      if (b.rescheduled_from) {
        const source = c.history().find(item => item.id === Number(b.rescheduled_from));
        const state = source?.fulfillment as { status: string; remaining: string } | undefined;
        if (b.result !== "承诺还款" || state?.status !== "已失约" || amount(state.remaining) !== amount(b.promised_amount))
          throw new Error("请重新确认失约记录与待催收金额");
      } else if (b.result === "承诺还款") {
        const available = c.availablePromise();
        if (amount(b.promised_amount) > available) throw new Error(`本次最多可承诺 ${money(available)} 元`);
      }
      const row = { ...b, rescheduled_from: Number(b.rescheduled_from) || null, receiptIndex: c.e.receipts.length,
        fulfillment: b.promised_on ? { status: "待履约", paid: "0.00", remaining: b.promised_amount, late: false } : null,
        id: c.followups.length + 1, employee: "演示员工", created_at: new Date().toISOString() };
      c.followups.unshift(row);
      return row;
    }
    if (path === "installments/mark-overdue") {
      let marked = 0;
      for (const { data } of contracts) {
        if (data.next_payment && data.next_payment.due_on < today && !data.next_payment.is_overdue) {
          data.next_payment.is_overdue = true;
          data.status = data.display_status = "OVERDUE";
          marked++;
        }
      }
      return { marked };
    }
    if (path === "installments/plan") return plan(b);
    if (path === "installments/stock-sale") {
      const e = entries.find(o => o.id === Number(b.order_id));
      if (!e || e.soldOn || e.type.is_zero_principal) throw new Error("请选择可分期的在库订单");
      const terms = plan(b);
      const schedule = b.schedule as unknown as { due_on: string }[];
      if (schedule?.length !== terms.periods) throw new Error("请核对分期计划");
      const c = contract(e, amount(b.principal), amount(b.down_payment, true), schedule.map(s => s.due_on),
        b.paid_on || today, amount(terms.service_fee, true), amount(terms.per_period));
      contracts.unshift(c);
      return c.data;
    }
    if (path === "rebates") {
      const e = entries.find(o => o.id === Number(b.source_order_id));
      if (!e || !["BUY", "SELL"].includes(b.rebate_type) || (b.rebate_type === "BUY" && e.type.is_zero_principal))
        throw new Error("订单或返点类型不支持");
      const value = amount(b.amount);
      const date = b.collected_on || today;
      const row = { id: ++sequence, revision: "1", rebate_no: "FD" + String(sequence).padStart(5, "0"), source_order_id: e.id,
        rebate_type: b.rebate_type, amount: money(value), status: "COLLECTED", collected_on: date,
        collected_at: date + "T12:00:00", operator: "体验访客", operator_user_ids: [1], pool_id: 1 };
      e.rebates.unshift(row);
      return row;
    }
    if (path === "cashflows" && b.ledger_type === "STUDIO") {
      const value = amount(b.amount);
      if (!["IN","OUT"].includes(b.direction) || !(b.direction === "IN" ? ["INCOME", "投资款"] : ["OFFICE", "利润提取"]).includes(b.category)) throw new Error("请选择模拟收支科目");
      const row = movement(b.category, b.direction === "IN" ? value : -value, b.occurred_on || today, "STUDIO", 0);
      if (["投资款", "利润提取"].includes(row.category)) row.source_type = "CAPITAL";
      row.note = b.note || "";
      movements.unshift(row);
      return row;
    }
    if (path === "deposits") {
      const value = amount(b.amount);
      if (b.source_order_id) throw new Error("体验押金暂不关联订单");
      const row = { id: deposits.length + 1, pool_id: 1, ledger_type: b.ledger_type || "BUSINESS",
        paid_amount: money(value), remaining_amount: money(value), returned_amount: "0.00", lost_amount: "0.00",
        paid_on: b.paid_on || today, expected_release_on: b.expected_release_on || null, status: "PAID", revision: "1", available_actions: ["RETURN", "LOSS"], operator: "体验访客" };
      movements.unshift(movement("DEPOSIT_HOLD", -value, row.paid_on, row.ledger_type, row.id));
      deposits.unshift({ ...row, action_history: [{ action: "HOLD", amount: row.paid_amount, flow_no: movements[0].flow_no,
        occurred_on: row.paid_on, operator: "体验访客", operator_user_ids: [1] }] });
      return row;
    }
    const action = /^deposits\/(\d+)\/(returns|losses)$/.exec(path);
    if (action) {
      const d = deposits.find(row => row.id === Number(action[1]));
      if (!d || b.expected_revision && b.expected_revision !== d.revision) throw new Error("请刷新押金");
      const value = amount(b.amount), left = amount(d.remaining_amount, true) - value;
      if (left < 0n) throw new Error("超过剩余押金");
      const release = action[2] === "returns";
      const field = release ? "returned_amount" : "lost_amount";
      d[field] = money(amount(d[field], true) + value);
      d.remaining_amount = money(left);
      d.status = (left ? "PARTIALLY_" : "") + (release ? "RETURNED" : "LOST");
      d.revision = String(Number(d.revision) + 1);
      if (!left) d.available_actions = [];
      if (release) movements.unshift(movement("DEPOSIT_RELEASE", value, b.released_on || today, d.ledger_type, d.id));
      d.action_history?.push({ action: release ? "RETURN" : "LOSS", amount: money(value),
        flow_no: release ? movements[0].flow_no : "", occurred_on: (release ? b.released_on : b.lost_on) || today,
        operator: "体验访客", operator_user_ids: [1] });
      return d;
    }
    const payment = /^installments\/(\d+)\/payments$/.exec(path);
    if (payment) {
      const c = contracts.find(item => item.data.id === Number(payment[1]));
      if (!c || b.expected_revision && b.expected_revision !== c.data.revision) throw new Error("请刷新合约");
      c.pay(amount(b.amount), b.paid_on || today, b.period_no == null ? undefined : Number(b.period_no));
      return { installment: c.data };
    }
    if (path === "reconciliations") {
      const balance = totals().balance;
      const actual = hundredths(String(b.statement_balance));
      if (actual === null) throw new Error("请填写实盘余额");
      if (checks.some(c => c.reconciled_on === (b.reconciled_on || today))) throw new Error("当天已有对账记录");
      if (b.adjust_balance && b.expected_system_balance && hundredths(b.expected_system_balance) !== balance) throw new Error("系统余额已变化");
      const delta = actual - balance;
      if (b.adjust_balance) adjustment += delta;
      const row = { id: checks.length + 1, pool_id: 1, reconciled_on: b.reconciled_on || today, account_label: pool.name,
        system_balance: money(balance), statement_balance: money(actual), difference: money(delta),
        created_at: new Date().toISOString(), operator: "体验访客", registration_reason: b.reason, auto_matched: !delta && !b.adjust_balance, status: delta && !b.adjust_balance ? "OPEN" : "RESOLVED", adjust_balance: Boolean(b.adjust_balance), reason: b.reason };
      checks.unshift(row);
      return row;
    }
    const match = /^reconciliations\/(\d+)\/(resolve|calibrate)$/.exec(path);
    if (match) {
      const row = checks.find(item => item.id === Number(match[1]));
      if (!row || row.status !== "OPEN") throw new Error("差异已处理");
      if (match[2] === "calibrate") {
        if (checks.some(item => item.id > row.id && item.adjust_balance)) throw new Error("已有更新校准");
        adjustment += hundredths(row.difference)!;
        row.adjust_balance = true;
      }
      row.resolved_at = new Date().toISOString();
      row.resolved_by = "体验访客";
      if (match[2] === "resolve") row.resolution_reason = b.reason;
      row.status = "RESOLVED";
      return row;
    }
  }
  // 从已有已售订单拆出模拟合约，保留原订单数量。小型自定义样本不自动补数据。
  if (entries.length >= 1000) {
    const yesterday = new Date(today + "T12:00:00");
    yesterday.setDate(yesterday.getDate() - 1);
    checks.push({ id: 1, pool_id: 1, reconciled_on: yesterday.toLocaleDateString("sv-SE"), account_label: pool.name,
      system_balance: "1000000.00", statement_balance: "999990.00", difference: "-10.00", status: "OPEN", reason: "模拟待核对差异" });
    for (const code of ["HS", "TH"]) {
      const sold = entries.filter(e => e.soldOn && e.type.code === code);
      const dates = [1, 2, 3].map(month => {
        const date = new Date(today + "T12:00:00");
        const day = date.getDate();
        date.setMonth(date.getMonth() + month + 1, 0);
        date.setDate(Math.min(day, date.getDate()));
        return date.toLocaleDateString("sv-SE");
      });
      for (const e of sold.slice(0, 3)) contracts.push(contract(e, e.sale, e.sale / 4n, dates, today));
      for (const e of sold.slice(3, 8)) write("rebates", { source_order_id: String(e.id), amount: "30", rebate_type: "SELL" });
    }
    for (const ledger_type of ["BUSINESS", "STUDIO"]) write("deposits", { amount: "500", ledger_type });
    movements.push(movement("INCOME", 80000n, today, "STUDIO", 3));
    movements.push(movement("OFFICE", -30000n, today, "STUDIO", 4));

  }
  return { today, heldToday, contracts, checks, deposits, movements, totals, write, updateRebate };
}

export const depositTotals = (rows: Deposit[]) => ({
  held: sumMoney(rows.map(d => d.remaining_amount)), paid: sumMoney(rows.map(d => d.paid_amount)),
  returned: sumMoney(rows.map(d => d.returned_amount)), lost: sumMoney(rows.map(d => d.lost_amount)),
});
