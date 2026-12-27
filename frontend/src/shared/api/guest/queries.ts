import { depositTotals, type finance } from "./finance";
import { report } from "./reports";
import { hundredths } from "../../lib/money";
import { previousReportPeriod, currentReportPeriod } from "../../lib/reportPeriod";
import { formatHundredths as money, sumMoney } from "../../lib/money";
import { type createLedger, execution, inventory, income } from "./ledger";
import { games, pool, reference, types } from "./references";

type Query = Record<string, string | undefined>;
export function read(ledger: ReturnType<typeof createLedger> & { book: ReturnType<typeof finance> }, path: string, q: Query) {
  const fixed = reference(path, q.order_type_code ?? "");
  if (fixed !== undefined) return fixed;
  const { entries, order, book } = ledger;
  const offset = Number(q.offset || 0), limit = Number(q.limit || 20);
  const page = <T,>(rows: T[]) => ({ items: rows.slice(offset, offset + limit), total: rows.length, offset, limit });
  const keyword = q.keyword?.trim().toLowerCase() ?? "";
  const matches = (text: string) => text.toLowerCase().includes(keyword);
  if (path.startsWith("reports/")) return report(path, q, entries, book, ledger.customers);
  if (path === "rebates") return entries.filter(e => !q.source_order_id || e.id === Number(q.source_order_id)).flatMap(e => e.rebates);
  const followup = /^installments\/(\d+)\/followups$/.exec(path);
  if (followup) return book.contracts.find(item => item.e.id === Number(followup[1]))?.history() ?? [];
  if (path === "installments" || path === "installments/totals") {
    const now = new Date();
    const today = now.toLocaleDateString("sv-SE");
    now.setDate(now.getDate() + 3);
    const last = now.toLocaleDateString("sv-SE");
    const reminders = {
      DUE_TODAY: { count: 0, amount: "0.00" }, DUE_SOON: { count: 0, amount: "0.00" },
      OVERDUE: { count: 0, amount: "0.00" },
    };
    const rows = book.contracts.map(({ e, data }) => ({ e, data })).filter(({ e, data }) => (!q.order_id || e.id === Number(q.order_id))
      && (!q.inst_no || q.inst_no === data.inst_no)
      && (!q.contract_type || q.contract_type === data.contract_type)
      && e.date >= (q.trade_date_from || "") && e.date <= (q.trade_date_to || "9999-12-31")
      && (matches(e.no) || matches(data.inst_no))).filter(({ data }) => {
        const windows = new Set<string>();
        if (["ACTIVE", "PENDING", "OVERDUE"].includes(data.status)) {
          for (const row of data.schedules) {
            const balance = hundredths(row.remaining_amount)!;
            if (balance <= 0n || row.due_on > last) continue;
            const key = row.due_on < today ? "OVERDUE" : row.due_on === today ? "DUE_TODAY" : "DUE_SOON";
            if (!windows.has(key)) reminders[key].count++;
            windows.add(key);
            reminders[key].amount = sumMoney([reminders[key].amount, money(balance)]);
          }
        }
        if (q.status === "PENDING") return data.status === "PENDING";
        return !q.status || (Object.prototype.hasOwnProperty.call(reminders, q.status) ? windows.has(q.status) : q.status === data.display_status);
      }).map(({ data, e }) => ({ ...data, order: order(e) }));
    return path === "installments" ? page(rows) : { reminders, total_count: rows.length, overdue_count: rows.filter(r => r.next_payment?.is_overdue).length,
      total_receivable: sumMoney(rows.map(r => r.total_receivable)), total_paid: sumMoney(rows.map(r => r.paid_amount)),
      total_remaining: sumMoney(rows.map(r => r.remaining_receivable)) };
  }
  if (path === "deposits/page") {
    const rows = book.deposits.filter(d => (!q.pool_id || d.pool_id === Number(q.pool_id)) && (!q.ledger_type || d.ledger_type === q.ledger_type) && (!q.status || d.status === q.status)
      && d.paid_on >= (q.paid_from || "") && d.paid_on <= (q.paid_to || "9999-12-31"));
    const end = new Date(book.today + "T12:00:00");
    end.setDate(end.getDate() + 7);
    const weekEnd = end.toLocaleDateString("sv-SE");
    const matchesDue = (day?: string | null) => {
      if (!q.due) return true;
      if (!day) return q.due === "missing";
      if (q.due === "today") return day === book.today;
      if (q.due === "overdue") return day < book.today;
      return q.due === "week" && day > book.today && day <= weekEnd;
    };
    const ageOf = (day: string) => {
      const days = (Date.parse(book.today) - Date.parse(day)) / 86400000;
      return days <= 7 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3;
    };
    const aging = [0, 1, 2, 3].map(age => {
      const matched = rows.filter(row => book.heldToday(row) > 0n && ageOf(row.paid_on) === age);
      return { age, count: matched.length, held: money(matched.reduce((sum, row) => sum + book.heldToday(row), 0n)) };
    });
    const available = String(q.outstanding_only) === "true" ? rows.filter(row => book.heldToday(row) > 0n && matchesDue(row.expected_release_on) && (q.age == null || ageOf(row.paid_on) === Number(q.age)))
      .sort((a, b) => (String(q.by_due) === "true" ? (a.expected_release_on || "9999").localeCompare(b.expected_release_on || "9999") : 0)
        || (String(q.by_amount) === "true" ? Number(book.heldToday(b) - book.heldToday(a)) : 0)
        || a.paid_on.localeCompare(b.paid_on) || a.id - b.id) : rows;
    return { ...page(available.map(row => ({ ...row, held_as_of_today: money(book.heldToday(row)) }))), totals: { ...depositTotals(rows), aging, held: money(rows.reduce((sum, row) => sum + book.heldToday(row), 0n)),
      matched_held: String(q.outstanding_only) === "true" ? money(available.reduce((sum, row) => sum + book.heldToday(row), 0n)) : null } };
  }
  if (path.startsWith("reconciliations/")) {
    const { balance, incoming, outgoing, adjustment } = book.totals();
    const system_balance = money(balance);
    if (path === "reconciliations/preview") return { system_balance };
    if (path === "reconciliations/page") {
      const rows = book.checks.filter(c => (!q.pool_id || c.pool_id === Number(q.pool_id))
        && c.reconciled_on >= (q.start || "") && c.reconciled_on <= (q.end || "9999-12-31") && (!q.status || q.status === c.status)
        && (!q.pending_as_of || (c.status === "OPEN" && c.reconciled_on <= q.pending_as_of)));
      const state = (c: typeof rows[number]) => c.adjust_balance ? "calibrated" : c.auto_matched ? "matched" : c.status === "OPEN" ? "open" : "resolved";
      const totals = { calibrated: 0, matched: 0, open: 0, resolved: 0 };
      for (const row of rows) totals[state(row)]++;
      const open = rows.filter(row => state(row) === "open");
      const absDifference = (row: typeof rows[number]) => {
        const amount = hundredths(row.difference)!;
        return amount < 0n ? -amount : amount;
      };
      const ageOf = (row: typeof rows[number]) => {
        const days = (Date.parse(book.today) - Date.parse((row.created_at ?? row.reconciled_on).slice(0, 10))) / 86400000;
        return days <= 7 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3;
      };
      const aging = [0, 1, 2, 3].map(age => {
        const band = open.filter(row => ageOf(row) === age);
        return { age, count: band.length, amount: money(band.reduce((sum, row) => sum + absDifference(row), 0n)) };
      });
      const filtered = q.age != null ? open.filter(row => ageOf(row) === Number(q.age))
        : rows.filter(row => !q.state || q.state === state(row));
      return { open_difference: money(open.reduce((sum, row) => sum + absDifference(row), 0n)), ...page(filtered), totals, aging };
    }
    const row = book.checks.find(c => path === "reconciliations/" + c.id + "/calibration-preview");
    if (row) return { statement_balance: row.statement_balance, current_balance: system_balance,
      projected_balance: money(balance + hundredths(row.difference)!) };
    if (path === "reconciliations/internal-check") return { start: currentReportPeriod().from, end: currentReportPeriod().to,
      as_of: new Date().toLocaleDateString("sv-SE"), items: [{ pool_id: 1, pool_name: pool.name, opening: "1000000.00",
        inflow: money(incoming), outflow: money(outgoing), transfer_in: "0", transfer_out: "0", adjustment: money(adjustment),
        calculated_balance: system_balance, system_balance, difference: "0", matched: true, invalid_transfer_flows: [],
        flow_count: entries.reduce((n, e) => n + execution(e, order(e)).detail_view.finance_rows.length, book.movements.length) }] };
  }
  const game_types = games.map(g => g.name);
  const scope = entries.filter(e => matches([e.no, e.login, e.name, e.supplier, e.buyer, e.game, "KU_" + String(e.id).padStart(5, "0")].join(" ")) &&
    (!q.game_type || e.game === q.game_type || games.find(g => g.value === q.game_type)?.name === e.game) &&
    (!q.order_no || e.no === q.order_no) &&
    (!q.business_mode || q.business_mode === e.type.business_mode) &&
    e.date >= (q.trade_date_from || q.date_from || "") && e.date <= (q.trade_date_to || q.date_to || "9999-12-31"));
  const filtered = scope.filter(e => (!q.order_type || e.type.code === q.order_type)
    && (!q.inventory_type || e.type.business_type === q.inventory_type));
  // 一次遍历按类型累加，避免 types × scope 嵌套扫描；键顺序与覆盖规则保持原样。
  const counts = (inventory: boolean) => {
    const byType = new Map(types.map(t => [t, 0]));
    for (const e of scope) {
      if (!inventory || !e.soldOn) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    }
    return Object.fromEntries(types.map(t => [inventory ? t.business_type : t.code, byType.get(t) ?? 0]));
  };
  if (String(q.sort_desc) === "false") filtered.reverse();
  const stock = filtered.filter(e => !e.soldOn);
  const total = filtered.length, active = stock.length + filtered.filter(e => e.pending).length;
  const held = money(stock.reduce((sum, e) => sum + e.buy - income(e), 0n));
  if (path === "orders" || path === "orders/ledger-summary") {
    const summary = { total_count: total, in_progress_count: active, completed_count: total - active,
      cancelled_count: 0, type_total: scope.length, type_counts: counts(false), status_counts: { ACTIVE: stock.length, INSTALLMENT: active - stock.length, COMPLETED: total - active }, game_types };
    if (path !== "orders") return summary;
    const result = page(filtered.filter(e => (!q.status || (e.pending ? "INSTALLMENT" : e.soldOn ? "COMPLETED" : "ACTIVE") === q.status)
      && (!q.account_status || (e.soldOn ? "SOLD" : "WAITING") === q.account_status)));
    return { ...result, items: result.items.map(order), summary };
  }
  if (path === "stocks/inventory/ledger") {
    const result = page(stock);
    return { ...result, items: result.items.map(e => inventory(e, order(e))), facet_total: scope.filter(e => !e.soldOn).length,
      type_counts: counts(true), game_types, stats: { account_count: stock.length, in_transit_cost: held, over_7d_count: 0, over_30d_count: 0 } };
  }
  if (path === "workbench/summary") {
    const period = q.all_time ? null : q.from && q.to ? { from: q.from, to: q.to } : currentReportPeriod();
    const within = entries.filter(e => !period || (e.date >= period.from && e.date <= period.to));
    return { period, orders: { total_count: total }, personal_orders: within.length,
      personal_customers: new Set(within.flatMap(e => [e.name, e.buyer]).filter(Boolean)).size,
      personal_earnings: null, personal_earnings_pending: false,
      inventory: { account_count: stock.length, aging_count: 0, overdue_count: 0 },
      installments: { total_count: book.contracts.length, overdue_count: book.contracts.filter(c => c.data.next_payment?.is_overdue).length } };
  }
  if (path === "finance/overview/occupied-orders") {
    const transit = q.kind === "transit";
    const rows = entries.filter(e => transit ? !e.soldOn : e.pending)
      .map(e => ({ order_id: e.id, order_no: e.no, amount: e.buy - income(e) }))
      .filter(row => transit ? row.amount !== 0n : row.amount > 0n)
      .sort((a, b) => a.amount === b.amount ? a.order_no.localeCompare(b.order_no) : a.amount > b.amount ? -1 : 1);
    return { items: rows.map(row => ({ ...row, amount: money(row.amount) })), total_amount: money(rows.reduce((n, row) => n + row.amount, 0n)) };
  }
  if (path === "finance/overview" || path === "finance/overview/balance-trend") {
    const period = currentReportPeriod();
    const { balance, incoming, outgoing, deposit, occupied, adjustment, held: inventoryCost } = book.totals();
    const asOf = new Date().toLocaleDateString("sv-SE");
    const dates = new Map<string, { inflow: bigint; outflow: bigint }>();
    for (const day = new Date(period.from); day.toISOString().slice(0, 10) <= asOf; day.setUTCDate(day.getUTCDate() + 1)) {
      dates.set(day.toISOString().slice(0, 10), { inflow: 0n, outflow: 0n });
    }
    function add(day: string, key: "inflow" | "outflow", amount: bigint) {
      const bucket = dates.get(day);
      if (bucket) bucket[key] += amount;
    }
    for (const entry of entries) {
      add(entry.date, "outflow", entry.buy);
      for (const row of execution(entry, order(entry)).detail_view.finance_rows) {
        if (row.direction === "收入") add(row.occurred_at?.slice(0, 10) || entry.date, "inflow", hundredths(row.amount)!);
      }
    }
    for (const row of book.movements) {
      if (row.source_type !== "TRANSFER") add(row.occurred_on, row.direction === "IN" ? "inflow" : "outflow", hundredths(row.amount)!);
    }
    const daily = Array.from(dates, ([day, row]) => ({ day, inflow: money(row.inflow), outflow: money(row.outflow) }));
    const periodIn = Array.from(dates.values()).reduce((sum, row) => sum + row.inflow, 0n);
    const periodOut = Array.from(dates.values()).reduce((sum, row) => sum + row.outflow, 0n);
    if (path === "finance/overview/balance-trend") {
      let ending = balance;
      let applied = adjustment;
      const days = [...dates].reverse().map(([day, flow]) => {
        const calibrations = book.checks.filter(row => row.adjust_balance && row.reconciled_on === day);
        const result = { day, balance: money(ending), accounts: [{ pool_id: pool.id, balance: money(ending),
          adjustment: money(applied), calibrated: calibrations.length > 0 }] };
        const delta = calibrations.reduce((sum, row) => sum + hundredths(row.difference)!, 0n);
        ending -= flow.inflow - flow.outflow + delta;
        applied -= delta;
        return result;
      }).reverse();
      return { days };
    }
    const opening = balance - periodIn + periodOut - adjustment;
    const available = money(balance);
    const open = book.checks.filter(c => c.status === "OPEN" && c.reconciled_on <= asOf);
    return { available, in_transit_cost: money(inventoryCost), installment_occupied: money(occupied), deposit_held: money(deposit),
      total_funds: money(balance + deposit + occupied + inventoryCost),
      open_count: open.length, open_difference: sumMoney(open.map(c => c.difference.replace(/^-/, ""))), period: { daily, start: period.from, end: period.to, as_of: asOf,
        opening: money(opening), inflow: money(periodIn), outflow: money(periodOut), net: money(periodIn - periodOut),
        transfer_in: "0.00", transfer_out: "0.00", adjustment: money(adjustment) },
      items: [{ pool_id: 1, pool_code: pool.code, pool_name: pool.name, status: "ACTIVE", is_default: true, note: null,
        income: money(incoming), expense: money(outgoing), cash_balance: available, available, deposit_held: money(deposit),
        transfer_in: "0.00", transfer_out: "0.00", adjustment: money(adjustment) }] };
  }
  const operatingMovements = () => book.movements.filter(m => m.source_type === "MANUAL"
    && !(m.direction === "IN" && m.category === "投资款") && !(m.direction === "OUT" && m.category === "利润提取"));
  if (path === "cashflows/withdrawal-limits") {
    const { balance, remaining, maximum } = book.withdrawalLimits();
    return { available: money(balance), unwithdrawn_profit: money(remaining), max_amount: money(maximum) };
  }
  if (path === "cashflows/studio-comparison") {
    const current = currentReportPeriod(), previous = previousReportPeriod();
    const grouped = new Map<string, { category: string; direction: string; current: bigint; previous: bigint }>();
    for (const row of operatingMovements()) {
      if (row.occurred_on < previous.from || row.occurred_on > current.to) continue;
      const key = JSON.stringify([row.direction, row.category]);
      const group = grouped.get(key) ?? { category: row.category, direction: row.direction, current: 0n, previous: 0n };
      group[row.occurred_on >= current.from ? "current" : "previous"] += hundredths(row.amount)!;
      grouped.set(key, group);
    }
    return { current: { from_date: current.from, to_date: current.to }, previous: { from_date: previous.from, to_date: previous.to },
      items: Array.from(grouped.values(), row => ({ ...row, current: money(row.current), previous: money(row.previous), change: money(row.current - row.previous) })) };
  }
  if (path === "cashflows" || path === "cashflows/studio-summary") {
    const studio = path !== "cashflows";
    const business = studio ? [] : entries.flatMap(e => execution(e, order(e)).detail_view.finance_rows.map(row => {
      const income = row.direction === "收入";
      const prefix = e.type.code === "HS" ? "SELF" : e.type.code;
      return {
        id: row.event_id, flow_no: row.flow_no, order_id: e.id, order_no: e.no, pool_id: pool.id, pool_name: pool.name,
        ledger_type: "BUSINESS", direction: income ? "IN" : "OUT", category: row.event_type, amount: row.amount,
        accounting_attribute: row.event_type === "REBATE" ? "REBATE_INCOME" : income ? prefix + "_REVENUE" : row.event_type === "BUY" ? prefix + "_DIRECT_COST" : "OTHER_EXPENSE",
        occurred_on: row.occurred_at?.slice(0, 10) || e.date, occurred_at: row.occurred_at, created_at: row.occurred_at,
        source_type: "ORDER_EVENT", source_id: row.event_id, created_by: "guest", note: row.action, is_reversed: false,
      };
    }));
    const partyOrders = new Set(keyword && !studio ? entries.filter(e => {
      const customerNo = (name: string) => name ? "KH" + String(ledger.customers.get(name)).padStart(4, "0") : "";
      const supplierNo = e.supplier ? "HZ" + String(ledger.suppliers.get(e.supplier)).padStart(4, "0") : "";
      return [e.name, e.buyer, e.supplier, customerNo(e.name), customerNo(e.buyer), supplierNo].some(matches);
    }).map(e => e.id) : []);
    const rows = [...business, ...(studio ? operatingMovements() : book.movements)].filter(row =>
      (matches([row.flow_no, row.order_no, row.note].join(" ")) || (row.order_id != null && partyOrders.has(row.order_id)))
      && (!q.effective_direction || row.direction === q.effective_direction)
      && (!q.flow_no || row.flow_no === q.flow_no)
      && row.occurred_on >= (q.occurred_from || "") && row.occurred_on <= (q.occurred_to || "9999-12-31")
      && (["pool_id", "order_id", "ledger_type", "direction", "category", "accounting_attribute", "created_by"] as const)
        .every(key => !q[key] || String(q[key]) === String(row[key])))
      .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
    if (String(q.sort_desc) === "false") rows.reverse();
    const incoming = rows.filter(row => row.direction === "IN");
    const outgoing = rows.filter(row => row.direction === "OUT");
    if (studio) {
      const income = sumMoney(incoming.map(row => row.amount)), expense = sumMoney(outgoing.map(row => row.amount));
      return { ...page(rows), count: rows.length, income, expense, net: money(hundredths(income)! - hundredths(expense)!),
        count_in: incoming.length, count_out: outgoing.length };
    }
    return { ...page(rows), total_in: sumMoney(incoming.map(row => row.amount)), count_in: incoming.length,
      total_out: sumMoney(outgoing.map(row => row.amount)), count_out: outgoing.length };
  }
  if (path.startsWith("counterparties")) {
    const profits = new Map<string, bigint>();
    for (const e of entries) {
      if (e.supplier && e.soldOn && !e.pending) profits.set(e.supplier, (profits.get(e.supplier) ?? 0n) + income(e) - e.buy);
    }
    const parties = [...ledger.suppliers].map(([display_name, id]) => ({ display_name, id, type: "PEER",
      cumulative_profit: money(profits.get(display_name) ?? 0n), counterparty_no: "HZ" + String(id).padStart(4, "0"), status: "ACTIVE", source: "demo", created_at: entries[0]?.date + "T09:00:00", is_active: true }))
      .filter(c => matches(c.display_name));
    if (path === "counterparties/page") return { ...page(parties), total_count: parties.length, month_count: parties.length, today_count: parties.length };
    if (["counterparties", "counterparties/options", "counterparties/options/by-ids"].includes(path)) return parties;
    const party = parties.find(c => path === "counterparties/" + c.id);
    if (!party) return undefined;
    const orders = entries.filter(e => e.supplier === party.display_name).map(e => ({
      order_id: e.id, order_no: e.no, order_type: e.type.code, trade_date: e.date, roles: ["PEER"], profit_recognized: Boolean(e.soldOn && !e.pending),
      status: e.pending ? "INSTALLMENT" : e.soldOn ? "COMPLETED" : "ACTIVE", profit: e.soldOn && !e.pending ? money(income(e) - e.buy) : null,
    }));
    const completed = orders.filter(o => o.status === "COMPLETED").length;
    return { ...party, orders, overview: { order_count: orders.length, active_order_count: orders.length - completed,
      completed_order_count: completed, cumulative_profit: party.cumulative_profit } };
  }
  if (path.startsWith("leads/")) {
    const leads = [...ledger.customers].slice(0, 32).map(([customer_display_name, id]) => ({
      id, customer_id: id, customer_display_name, lead_no: "XQ" + String(id).padStart(4, "0"),
      request_type: id % 2 ? "FIND_ACCOUNT" : "SELL_ACCOUNT", budget: String(1000 + id * 100),
      target: games[id % games.length].name, status: "OPEN", created_at: entries[0]?.date + "T10:00:00",
      created_by: "guest", extra_values: {},
    })).filter(l => matches([l.customer_display_name, l.lead_no, l.target].join(" "))
      && (!q.customer_id || l.customer_id === Number(q.customer_id))
      && (!q.request_type || q.request_type === l.request_type) && (!q.status || q.status === l.status));
    if (path === "leads/page") return page(leads);
    if (path === "leads/summary") return { total_count: leads.length, open_count: leads.length };
    return leads.find(l => path === "leads/" + l.id);
  }
  if (path.startsWith("customers")) {
    const profit = new Map<string, bigint>();
    for (const e of entries) {
      if (e.soldOn && !e.pending) for (const name of new Set([e.name, e.buyer])) profit.set(name, (profit.get(name) ?? 0n) + income(e) - e.buy);
    }
    const customers = [...ledger.customers].map(([display_name, id]) => ({ id, display_name,
      cumulative_profit: money(profit.get(display_name) ?? 0n), customer_no: "KH" + String(id).padStart(4, "0"), status: "ACTIVE", created_at: entries[0]?.date + "T09:00:00" }))
      .filter(c => matches(c.display_name + " " + c.customer_no));
    if (path === "customers") return page(customers);
    if (path === "customers/summary") return { total_count: customers.length, today_count: customers.length, month_count: customers.length };
    if (path === "customers/options" || path === "customers/options/by-ids") return customers;
    const customer = customers.find(c => c.id === Number(path.split("/")[1]));
    if (customer && path === "customers/" + customer.id + "/detail") {
      const related = entries.filter(e => e.name === customer.display_name || e.buyer === customer.display_name);
      const business = related.map(e => ({ ...order(e), order_id: e.id,
        roles: order(e).customers.filter(c => c.id === customer.id).map(c => c.role), profit: e.soldOn && !e.pending ? money(income(e) - e.buy) : null }));
      const completed = related.filter(e => e.soldOn && !e.pending).length;
      const installments = book.contracts.filter(c => c.e.buyer === customer.display_name).map(({ e, data }) => ({
        ...data, order_no: e.no, remaining_amount: data.remaining_receivable,
        overdue_periods: data.schedules.filter(row => row.display_status === "OVERDUE").length,
      }));
      return { customer, business, installments, audit: [], overview: {
        order_count: related.length, completed_order_count: completed, active_order_count: related.length - completed,
        cancelled_order_count: 0, cumulative_profit: customer.cumulative_profit, last_trade_date: related[0]?.date,
        installment_paid_total: sumMoney(installments.map(i => i.paid_amount)),
        installment_receivable_total: sumMoney(installments.map(i => i.total_receivable)),
        installment_remaining_total: sumMoney(installments.map(i => i.remaining_amount)),
        overdue_period_count: installments.reduce((total, row) => total + row.overdue_periods, 0),
      } };
    }
    if (customer && path === "customers/" + customer.id) return customer;
  }
  const detail = /^orders\/(\d+)(?:\/(ledger-row|execution-detail|cashflow-details))?$/.exec(path);
  if (detail) {
    const e = entries.find(item => item.id === Number(detail[1]));
    if (e) {
      if (detail[2] === "execution-detail") return execution(e, order(e));
      if (detail[2] === "cashflow-details") {
        const rows = execution(e, order(e)).detail_view.finance_rows;
        return {
          items: rows.map(row => ({
            id: row.event_id, pool_id: pool.id, flow_no: row.flow_no, category: row.event_type,
            direction: row.direction === "收入" ? "IN" : "OUT", amount: row.amount, created_at: row.occurred_at,
            kind: "OTHER", editable_details: false, amount_only: false, note: "", rebate_id: null,
            operator_user_ids: row.operator_user_ids, operator: row.operator,
          })),
          summary: { total_in: money(income(e)), total_out: money(e.buy), count_in: rows.filter(row => row.direction === "收入").length, count_out: rows.filter(row => row.direction === "支出").length },
        };
      }
      return order(e);
    }
  }
}
