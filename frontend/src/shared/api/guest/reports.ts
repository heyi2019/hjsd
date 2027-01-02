import { formatHundredths as money, hundredths } from "../../lib/money";
import { amount, income, rebateTotal, type Entry } from "./ledger";
import type { finance } from "./finance";
import { types } from "./references";

export function report(path: string, q: Record<string, string | undefined>, entries: Entry[], book: ReturnType<typeof finance>, customers: Map<string, number>) {
  if (path === "reports/loss-orders" && q.day) {
    path = "reports/analysis-orders";
    q = { dimension: "risk", from: q.day, to: q.day };
  }
  const within = (date: string) => date >= (q.from || "") && date <= (q.to || "9999-12-31");
  const sold = entries.filter(e => e.soldOn && !e.pending && within(e.soldOn) && (!q.order_type || e.type.code === q.order_type));
  const inbound = entries.filter(e => within(e.date));
  const stock = inbound.filter(e => !e.soldOn);
  const sum = (rows: Entry[], field: (e: Entry) => bigint) => rows.reduce((n, e) => n + field(e), 0n);
  const cost = (e: Entry) => e.buy;
  function business(rows: Entry[]) {
    const main = sum(rows, income), expense = sum(rows, cost);
    return { order_count: rows.length, main_income: money(main), cost: money(expense), main_profit: money(main - expense) };
  }
  const page = <T,>(rows: T[]) => {
    const offset = Number(q.offset || 0);
    if (String(q.sort_desc) === "false") rows.reverse();
    return rows.slice(offset, offset + Number(q.limit || rows.length));
  };
  if (path === "reports/business-pnl") return { total: business(sold), items: types.map(t => ({
    order_type: t.code, business_mode: t.business_mode, business_type: t.business_type, ...business(sold.filter(e => e.type === t)),
  })) };
  const profit = (rows: Entry[]) => ({
    income: money(sum(rows, income)), cost: money(sum(rows, cost)), rebate: money(sum(rows, rebateTotal)),
    net_profit: money(sum(rows, income) - sum(rows, cost)),
    personnel_cost: "0.00", order_net_profit: money(sum(rows, income) - sum(rows, cost)),
  });
  if (path === "reports/order-profit") {
    const rows = sold.filter(e => (!q.keyword || e.no.toLowerCase().includes(q.keyword.trim().toLowerCase())) && (!q.game || (e.game || "未填写") === q.game)
      && (!q.channel || q.channel === "模拟区服"));
    const months = new Map<string, { count: number; amount: bigint }>();
    if ((q.game || q.channel) && !q.keyword) for (const entry of rows) {
      const month = entry.soldOn.slice(0, 7);
      const point = months.get(month) ?? { count: 0, amount: 0n };
      point.count++;
      point.amount += income(entry) - cost(entry);
      months.set(month, point);
    }
    return { months: [...months.keys()].sort().map(month => ({
      month, count: months.get(month)!.count, amount: money(months.get(month)!.amount),
    })), total: profit(rows), count: rows.length, items: page(rows).map(e => ({
      order_id: e.id, order_no: e.no, order_type: e.type.code, trade_date: e.date, sale_date: e.soldOn,
      status: "COMPLETED", extra_values: {}, option_label_snapshot: {}, ...profit([e]),
    })) };
  }
  if (path === "reports/analysis" || path === "reports/analysis-orders" || path === "reports/customer-buyers") {
    const dimension = path === "reports/customer-buyers" ? "customer" : q.dimension;
    const cycleDays = (e: Entry) => Math.round((Date.parse(e.soldOn) - Date.parse(e.date)) / 86400000);
    const groups = new Map<string, Entry[]>();
    const inventory = dimension === "stock" || dimension === "age";
    const buyerNumber = (name: string) => customers.has(name) ? "KH" + String(customers.get(name)).padStart(4, "0") : null;
    const frequency = new Map<string, number>();
    for (const e of sold) frequency.set(e.buyer, (frequency.get(e.buyer) ?? 0) + 1);
    for (const e of inventory ? stock : sold) {
      if (dimension === "risk" && income(e) >= e.buy) continue;
      const key = dimension === "customer" ? (!e.buyer ? "未关联买家" : frequency.get(e.buyer) === 1 ? "期内单次购买" : "期内复购") : dimension === "game" || dimension === "stock" ? e.game
        : dimension === "channel" ? "模拟区服" : dimension === "age" ? "0-7天" : e.type.name;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }
    if (path === "reports/customer-buyers") {
      const names = new Set((q.group === "成交买家" ? sold : groups.get(q.group || "") ?? []).map(e => e.buyer).filter(Boolean));
      return Array.from(names, name => ({ name, customer_id: customers.get(name), customer_no: buyerNumber(name), count: frequency.get(name)! }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }
    if (path === "reports/analysis-orders") {
      const group = (dimension === "risk" && !q.group && q.from && q.to || dimension === "customer" && q.group === "成交买家" && q.customer_id) ? sold : groups.get(q.group || "") ?? [];
      if (dimension === "efficiency" && String(q.cycle) === "true") return (q.group ? group : sold).map(e => ({
        id: e.id, number: e.no, trade_date: e.date, day: e.soldOn, days: cycleDays(e),
      })).sort((a, b) => b.days - a.days || b.id - a.id);
      if (inventory) {
        const items = group.filter(() => q.overdue !== "true").map(e => ({
        id: e.id, number: e.no, day: e.date, days: 0, cost: money(cost(e) - income(e)),
        }));
        return String(q.include_total) === "true" ? { items, total: money(items.reduce((n, row) => n + amount(row.cost), 0n)), by_source: {} } : items;
      }
      return group.filter(e => !q.customer_id || Number(q.customer_id) === customers.get(e.buyer)).filter(e => (dimension === "customer" && String(q.customer_orders) === "true") || income(e) < cost(e)).map(e => ({
        id: e.id, number: e.no, day: e.soldOn, ...profit([e]), profit: money(income(e) - cost(e)),
      }));
    }
    const rows = Array.from(groups, ([name, list]) => {
      const recognized = list.filter(e => e.soldOn);
      const net = sum(recognized, income) - sum(recognized, cost);
      const expense = sum(list, cost) - (inventory ? sum(list, income) : 0n);
      const base = dimension === "efficiency" ? expense : sum(list, income);
      return { ...(dimension === "customer" ? { buyer_count: name === "未关联买家" ? null : new Set(list.map(e => e.buyer)).size } : {}),
        name, key: name, count: list.length, kind: null, days: dimension === "efficiency" ? (list.reduce((sum, e) => sum + cycleDays(e), 0) / list.length).toFixed(2) : "0", overdue: 0, cost: money(expense),
        income: money(sum(recognized, income)), profit: money(net), losses: recognized.filter(e => income(e) < e.buy).length,
        average: money(net / BigInt(list.length)), rate: base && !(dimension === "efficiency" && list[0].type.is_zero_principal) ? money(net * 10000n / base) : null };
    });
    rows.sort((a, b) => {
      const delta = hundredths(a.profit)! - hundredths(b.profit)!;
      return (dimension === "risk" ? 1 : -1) * (delta < 0n ? -1 : delta > 0n ? 1 : 0);
    });
    if (dimension === "customer" && q.limit) {
      const months = new Map<string, Set<string>>();
      for (const entry of sold) {
        if (!entry.buyer) continue;
        const month = entry.soldOn.slice(0, 7);
        const buyers = months.get(month) ?? new Set<string>();
        buyers.add(entry.buyer);
        months.set(month, buyers);
      }
      return { total: rows.length, items: page(rows), distinct_buyers: new Set(sold.map(e => e.buyer).filter(Boolean)).size,
        buyer_months: [...months.keys()].sort().map(month => ({ month, count: months.get(month)!.size })) };
    }
    if (dimension === "efficiency" && q.limit) {
      const months = new Map<string, { month: string; count: number; total_days: number }>();
      for (const entry of sold) {
        const month = entry.soldOn.slice(0, 7);
        const point = months.get(month) ?? { month, count: 0, total_days: 0 };
        point.count++;
        point.total_days += cycleDays(entry);
        months.set(month, point);
      }
      return { total: rows.length, items: page(rows), cycle_months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)) };
    }
    if (dimension === "risk" && q.limit) {
      const losses = new Map<string, { count: number; profit: bigint }>();
      for (const entry of Array.from(groups.values()).flat()) {
        const day = losses.get(entry.soldOn) ?? { count: 0, profit: 0n };
        losses.set(entry.soldOn, { count: day.count + 1, profit: day.profit + income(entry) - cost(entry) });
      }
      return { total: rows.length, items: page(rows), loss_days: [...losses.keys()].sort().map(day => ({
        day, count: losses.get(day)!.count, profit: money(losses.get(day)!.profit),
      })) };
    }
    return q.limit ? { total: rows.length, items: page(rows) } : rows;
  }
  const studio = book.movements.filter(m => m.source_type === "MANUAL" && within(m.occurred_on));
  if (path === "reports/monthly-details") {
    const direction = q.metric === "recognized_income" || q.metric === "studio_other_income" ? "IN" : "OUT";
    const items = [
      ...(q.metric === "recognized_income" ? sold.filter(e => income(e)).map(e => ({
        id: e.id, number: e.no, day: e.soldOn, amount: money(income(e)), source: "订单收入",
      })) : []),
      ...(q.metric === "recognized_expense" || q.metric === "sold_cost" ? sold.filter(e => cost(e)).map(e => ({
        id: e.id, number: e.no, day: e.soldOn, amount: money(cost(e)), source: q.metric === "sold_cost" ? "售出成本" : "订单支出",
      })) : []),
      ...studio.filter(m => q.metric !== "sold_cost" && m.direction === direction).map(m => ({
        id: m.id, number: m.flow_no, day: m.occurred_on, amount: m.amount, source: m.category, pool_id: m.pool_id, pool_name: m.pool_name,
      })),
    ].sort((a, b) => b.day.localeCompare(a.day));
    const totals = new Map<string, bigint>();
    for (const row of items) totals.set(row.source, (totals.get(row.source) ?? 0n) + amount(row.amount));
    return { items, total: money([...totals.values()].reduce((a, b) => a + b, 0n)),
      by_source: Object.fromEntries([...totals].map(([key, value]) => [key, money(value)])) };
  }
  const dates = [...new Set([...sold.map(e => e.soldOn), ...inbound.map(e => e.date), ...studio.map(m => m.occurred_on)])].sort().reverse();
  function results(prefix: string) {
    const rows = sold.filter(e => e.soldOn.startsWith(prefix));
    const purchases = inbound.filter(e => e.date.startsWith(prefix));
    const manual = (direction: string) => studio.reduce((n, m) => m.direction === direction && m.occurred_on.startsWith(prefix) ? n + amount(m.amount) : n, 0n);
    const sales = sum(rows, income), costs = sum(rows, cost), other = manual("IN"), expense = manual("OUT");
    const net = money(sales + other - costs - expense);
    return { order_count: purchases.length, recognized_order_count: rows.length, inbound_order_count: purchases.length,
      inbound_occupied: money(sum(purchases, cost)), outbound_order_count: rows.length, outbound_profit: money(sales - costs),
      recognized_income: money(sales + other), recognized_expense: money(costs + expense), net_profit: net,
      order_profit: money(sales - costs), sales_income: money(sales), studio_other_income: money(other), studio_expense: money(expense), order_net_profit: money(sales - costs), studio_net: money(expense - other), cost: money(costs), operating_expense: money(expense),
      rebate_income: money(sum(rows, rebateTotal)), operating_profit: net,
      active_order_count: purchases.filter(e => !e.soldOn || e.pending).length, sold_cost: money(costs),
      in_transit_cost: money(sum(stock, cost) - sum(stock, income)), deposit_held: money(book.totals().deposit),
      studio_cost: money(expense), account_sale_profit: money(sales - costs), profit: net };
  }
  if (path === "reports/investment" || path === "reports/investment-flows" || path === "reports/capital-ledger") {
    const capital = book.movements.filter(m => m.source_type === "CAPITAL" && within(m.occurred_on));
    if (path !== "reports/investment") {
      const group = (direction: unknown) => {
        const items = capital.filter(m => m.direction === direction).map(m => ({
          id: m.id, number: m.flow_no, pool_id: m.pool_id, pool_name: m.pool_name, day: m.occurred_on, amount: m.amount,
        }));
        return { items, total: money(items.reduce((n, m) => n + amount(m.amount), 0n)), by_source: {} };
      };
      if (path === "reports/capital-ledger") return { IN: group("IN"), OUT: group("OUT") };
      const result = group(q.direction);
      return String(q.include_total) === "true" ? result : result.items;
    }
    const months = [...new Set([...dates, ...capital.map(m => m.occurred_on)].map(d => d.slice(0, 7)))].sort();
    function investment(prefix: string) {
      const total = (direction: string) => money(capital.reduce((n, m) =>
        m.direction === direction && m.occurred_on.startsWith(prefix) ? n + amount(m.amount) : n, 0n));
      return { investment: total("IN"), withdrawal: total("OUT"), operating_profit: results(prefix).operating_profit };
    }
    return { items: months.map(month => ({ month, ...investment(month) })),
      total: { ...investment(""), net_profit: results("").net_profit } };
  }
  if (path === "reports/data-center") return results("");
  if (path === "reports/daily-pnl") return { items: dates.map(date => ({ date, ...results(date) })) };
  if (path === "reports/monthly-pnl") return { total: results(""), items: [...new Set(dates.map(d => d.slice(0, 7)))].map(month => ({ month, ...results(month) })) };
}
