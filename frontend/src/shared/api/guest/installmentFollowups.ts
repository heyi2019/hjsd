import { today as localToday } from "../../lib/format";
import { formatHundredths as money } from "../../lib/money";
import type { CollectionFollowup, CollectionFollowupDraft } from "../types/installments";
import { amount, type Entry } from "./ledger";

export class FollowupConflict extends Error {}

type RecordEntry = { row: CollectionFollowup; registered: string; receiptIndex: number };
type PromiseState = { registered: string; due: string; promised: bigint; remaining: bigint; paid: bigint; late: boolean; replaced: boolean };

function fulfillment(state: PromiseState, today: string): CollectionFollowup["fulfillment"] {
  const { paid, remaining, promised, due, replaced, late } = state;
  const status = replaced ? "已重新约期" : paid === promised ? "已履约" : !remaining ? "无需催收"
    : today > due ? "已失约" : paid ? "部分履约" : "待履约";
  return { status, paid: money(paid), remaining: money(remaining), late: status === "已履约" && late };
}

// 跟进记录保存当时已登记的收款笔数。同日先后按登记顺序，早于登记日的补录只减少可催余额。
function allocate(records: RecordEntry[], receipts: Entry["receipts"], total: bigint, today: string) {
  const states = new Map<number, PromiseState>();
  const active = new Map<number, PromiseState>();
  let balance = total;
  let cursor = 0;
  function cap() {
    let left = balance;
    for (const [id, state] of active) {
      if (state.remaining > left) state.remaining = left;
      left -= state.remaining;
      if (!state.remaining) active.delete(id);
    }
  }
  for (let index = 0; index <= receipts.length; index++) {
    while (records[cursor]?.receiptIndex === index) {
      const { row, registered } = records[cursor++];
      if (!row.promised_on) continue;
      if (row.rescheduled_from != null) {
        const prior = states.get(row.rescheduled_from)!;
        prior.replaced = true;
        prior.remaining = 0n;
        active.delete(row.rescheduled_from);
      }
      const promised = amount(row.promised_amount!);
      const state = { registered, due: row.promised_on, promised, remaining: promised, paid: 0n, late: false, replaced: false };
      states.set(row.id, state);
      active.set(row.id, state);
    }
    const receipt = receipts[index];
    if (!receipt) break;
    balance -= receipt.value;
    if (receipt.date > today) continue;
    let available = receipt.value;
    for (const [id, state] of active) {
      if (!available || receipt.date < state.registered) break;
      const used = available < state.remaining ? available : state.remaining;
      state.paid += used;
      state.remaining -= used;
      available -= used;
      if (receipt.date > state.due) state.late = true;
      if (!state.remaining) active.delete(id);
    }
    // 补录减少当时可催总额，优先保留较早的承诺，后续重新约期不恢复已扣减的限额。
    if (available) cap();
  }
  cap();
  return states;
}

export function installmentFollowups(entry: Entry, total: bigint) {
  const records: RecordEntry[] = [];
  function history() {
    const today = localToday();
    const states = allocate(records, entry.receipts, total, today);
    return records.map(({ row }) => {
      const state = states.get(row.id);
      return state ? { ...row, fulfillment: fulfillment(state, today) } : row;
    }).reverse();
  }

  function addFollowup(input: CollectionFollowupDraft & { previous_id: number | null }) {
    const { previous_id, ...draft } = input;
    const now = new Date();
    const today = now.toLocaleDateString("sv-SE");
    const balance = total - entry.sale;
    if (!entry.pending || balance <= 0n) throw new FollowupConflict("合约当前无法跟进");
    if (previous_id !== (records.length || null)) throw new FollowupConflict("跟进记录已更新，请核对最新记录后再保存");
    const row: CollectionFollowup = { ...draft, id: records.length + 1, employee: "演示员工",
      is_mine: true, created_at: now.toISOString(), fulfillment: null };
    if (draft.result === "承诺还款") {
      if (!draft.promised_on || draft.promised_on < today) throw new Error("承诺还款日期不能早于今天");
      const promised = amount(draft.promised_amount ?? undefined);
      const states = allocate(records, entry.receipts, total, today);
      if (draft.rescheduled_from != null) {
        const source = states.get(draft.rescheduled_from);
        if (!source || fulfillment(source, today)?.status !== "已失约" || source.remaining !== promised)
          throw new FollowupConflict("请重新确认失约记录与待催收金额");
      } else {
        let available = balance;
        for (const state of states.values()) available -= state.remaining;
        if (promised > available) throw new Error(`本次最多可承诺 ${money(available)} 元`);
      }
      row.promised_amount = money(promised);
      row.fulfillment = { status: "待履约", paid: "0.00", remaining: row.promised_amount, late: false };
    } else if (draft.promised_on != null || draft.promised_amount != null || draft.rescheduled_from != null) {
      throw new Error("只有承诺还款可以登记承诺日期和金额");
    }
    records.push({ row, registered: today, receiptIndex: entry.receipts.length });
    return row;
  }
  return { history, addFollowup };
}
