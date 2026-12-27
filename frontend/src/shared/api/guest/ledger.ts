import type { DemoOrder } from "../guest.api";
import { formatHundredths as money, hundredths } from "../../lib/money";
import { games, guestUser, pool, types } from "./references";

type Draft = {
  order_type?: string; trade_date?: string; account_snapshot?: { game_account?: string; game_type?: string };
  customer_roles?: { customer_id: number }[]; customer_input?: { display_name?: string; nickname?: string };
  initial_buy?: { amount?: string }; initial_costs?: { amount?: string }[]; sale_amount?: string; counterparty_input?: { display_name: string }; amount?: string; occurred_on?: string;
  event_type?: string; sale_mode?: string;
};
const operator = guestUser.display_name;

export const amount = (raw?: string, allowZero = false) => {
  const cents = hundredths(String(raw ?? ""));
  if (cents === null || (!allowZero && cents === 0n) || cents < 0n || cents > 99999999999n) throw new Error("请输入有效的模拟金额");
  return cents;
};

function entry(id: number, no: string, game: string, login: string, party: string, buy: bigint, date: string,
  sale = 0n, price: bigint | null = null, costs: bigint[] = []) {
  const type = types.find(t => t.code === no.slice(0, 2));
  if (!type) throw new Error("不支持该模拟订单类型");
  const pickup = type.code === "TH";
  return { id, no, type, game, login, name: pickup ? "" : party, supplier: pickup ? party : "", buyer: "",
    principal: buy, costs, buy: costs.reduce((sum, value) => sum + value, buy), date, sale, price, pending: false, receipts: [] as { value: bigint; date: string }[],
    rebates: [] as import("../types/finance").Rebate[], soldOn: sale ? date : "" };
}
export type Entry = ReturnType<typeof entry>;

// 未结清合约可能还没有首笔实收，结清后仍需按分期展示售出和收款。
const isInstallment = (e: Entry) => e.pending || e.receipts.length > 0;
const saleEventAmount = (e: Entry) => isInstallment(e) ? e.price ?? e.sale : e.sale;

export const rebateTotal = (e: Entry) => e.rebates.reduce((n, r) => n + amount(r.amount), 0n);
export const income = (e: Entry) => e.sale + rebateTotal(e);

export function createLedger(seed: DemoOrder[]) {
  const today = new Date().toLocaleDateString("sv-SE");
  const entries = seed.map(([no, game, name, buy, income, status, price], index) => {
    const id = seed.length - index;
    const e = entry(id, no, game, "体验账号" + String(id).padStart(4, "0"), name, BigInt(buy) * 100n,
      today, BigInt(income) * 100n, status === "已售出" ? BigInt(price ?? income) * 100n : null);
    if (status === "已售出") e.soldOn = today;
    return e;
  });
  const customers = new Map<string, number>();
  const suppliers = new Map<string, number>();
  function register(e: Entry) {
    if (e.name && !customers.has(e.name)) customers.set(e.name, customers.size + 1);
    if (e.supplier && !suppliers.has(e.supplier)) suppliers.set(e.supplier, suppliers.size + 1);
  }
  entries.forEach(register);
  const names = [...customers.keys()];
  if (entries.length >= 1000 && names.length) {
    for (const e of entries) if (e.soldOn) e.buyer = names[e.id % names.length];
  }

  function registerBuyer(e: Entry, buyer: Draft["customer_input"]) {
    e.buyer = buyer?.display_name ?? buyer?.nickname ?? "";
    if (e.buyer && !customers.has(e.buyer)) customers.set(e.buyer, customers.size + 1);
  }

  function order(e: Entry) {
    const { code, business_mode, business_type } = e.type;
    const role = code === "DG" ? "CONSIGNOR" : "SELLER";
    const stamp = e.date + "T09:00:00";
    return {
      id: e.id, order_no: e.no, order_type: code, business_mode, business_type,
      trade_date: e.date, created_at: stamp, account_id: e.id, owner_id: 1, status: e.pending ? "INSTALLMENT" : e.soldOn ? "COMPLETED" : "ACTIVE",
      stock_no: "KU_" + String(e.id).padStart(5, "0"), account_game_account: e.login, account_game_type: e.game,
      account_status: e.soldOn ? "SOLD" : "WAITING", account_business_mode: business_mode, inventory_entry_at: stamp,
      customers: [{ name: e.name, role }, { name: e.buyer, role: "BUYER" }]
        .filter(c => c.name).map(c => ({ ...c, id: customers.get(c.name) })), counterparties: e.supplier
          ? [{ name: e.supplier, id: suppliers.get(e.supplier), role: "PEER" }] : [],
      supplier_name: e.supplier, supplier_linked: Boolean(e.supplier),
      party_name: e.name || e.supplier, party_type: code === "TH" ? "counterparty" : "customer", party_role: code === "TH" ? "PEER" : role, business_operator: operator, inventory_operator: operator,
      cost_amount: money(e.buy), profit_base: e.pending ? null : money(income(e) - e.buy), last_event_type: e.soldOn ? "SELL" : "BUY",
      last_event_amount: money(e.soldOn ? saleEventAmount(e) : e.buy), last_event_on: e.soldOn || e.date, sale_amount: e.price === null ? null : money(e.price),
      consignment_profit_recognition_date: code === "DG" && e.soldOn || null,
      sale_operator: e.soldOn ? operator : null, outbound_at: e.soldOn ? e.soldOn + "T15:00:00" : null,
      sale_at: e.soldOn ? e.soldOn + "T15:00:00" : null, extra_values: { business_responsible_ids: [1] }, option_label_snapshot: {},
    };
  }
  function write(path: string, body: Draft) {
    const type = types.find(item => item.code === body.order_type);
    if (path === "orders" && type) {
      const login = body.account_snapshot?.game_account?.trim();
      const code = body.account_snapshot?.game_type;
      const game = games.find(g => g.value === code || g.name === code);
      if (!login || !game) throw new Error("请填写游戏和账号");
      if (entries.some(e => e.login === login && !e.soldOn)) throw new Error("该模拟账号已在库存中");
      if (entries.length >= 9999) throw new Error("体验订单已达上限，请重新进入");
      const name = [...customers].find(([, id]) => id === body.customer_roles?.[0]?.customer_id)?.[0]
        ?? body.customer_input?.display_name ?? body.customer_input?.nickname ?? "";
      const serial = entries.reduce((n, e) => e.type === type ? Math.max(n, Number(e.no.slice(2))) : n, 0) + 1;
      const no = type.code + String(serial).padStart(4, "0");
      const party = type.code === "TH" ? body.counterparty_input?.display_name ?? "" : name;
      const buy = type.is_zero_principal ? 0n : amount(body.initial_buy?.amount);
      const costs = (body.initial_costs ?? []).map(item => amount(item.amount));
      const next = entry(entries.length + 1, no, game.name, login, party, buy, body.trade_date || today, 0n, null, costs);
      register(next);
      entries.unshift(next);
      return order(next);
    }
    const sale = /^orders\/(\d+)\/(stock-sale|events)$/.exec(path);
    if (sale && (sale[2] === "stock-sale" || body.event_type === "SELL") && body.sale_mode !== "INSTALLMENT") {
      const e = entries.find(item => item.id === Number(sale[1]));
      if (!e || e.soldOn) throw new Error("此账号已不在库");
      const income = amount(body.amount, e.type.is_zero_principal);
      const price = e.type.is_zero_principal ? (body.sale_amount ? amount(body.sale_amount, true) : null) : income;
      e.price = price;
      e.sale = income;
      registerBuyer(e, body.customer_input);
      e.soldOn = body.occurred_on || today;
      return { event: { id: e.id * 2, event_type: "SELL", order_id: e.id, amount: money(e.sale), occurred_on: e.soldOn },
        cashflow_no: e.sale ? "SR" + String(e.id).padStart(5, "0") : null };
    }
    throw new Error("此操作未开放体验，未保存任何数据");
  }
  return { entries, customers, suppliers, order, write, registerBuyer };
}

export function inventory(e: Entry, order: ReturnType<ReturnType<typeof createLedger>["order"]>) {
  const account = { id: e.id, stock_no: order.stock_no, source_order_id: e.id, source_order_no: e.no, game_type: e.game,
    game_account: e.login, business_mode: e.type.business_mode, inventory_type: e.type.business_type, status: order.account_status,
    inventory_status: e.soldOn ? "OUT_OF_STOCK" : "IN_STOCK", inventory_entry_at: order.created_at, cost_amount: money(e.buy),
    actual_cost: money(e.buy - income(e)), buy_date: e.date, account_images: [], extra_values: {}, inventory_operator: operator,
    created_at: order.created_at, inventory_age_days: 0, inventory_age_level: "NORMAL" };
  return { account, order };
}

export function execution(e: Entry, order: ReturnType<ReturnType<typeof createLedger>["order"]>) {
  const { account } = inventory(e, order);
  const items = [
    { action: e.type.name + "入库", kind: e.type.is_zero_principal ? "INBOUND" : "BUY", value: e.principal },
    ...e.costs.map(value => ({ action: "附加成本", kind: "COST", value })),
    ...(isInstallment(e) ? [{ action: "分期售出", kind: "SELL", value: saleEventAmount(e) }] : []),
    ...e.receipts.map(r => ({ action: "分期收款", kind: "PAYMENT", value: r.value, date: r.date })),
    ...e.rebates.map(r => ({ action: "返点", kind: "REBATE", value: amount(r.amount), date: r.collected_on })),
    ...(e.soldOn && !isInstallment(e) ? [{ action: e.type.is_zero_principal ? "代挂佣金" : "售出", kind: "SELL", value: e.sale }] : []),
  ];
  const events = items.map(({ kind, value }, i) => ({
    id: e.id + 10000 * i, event_type: kind, amount: money(value),
    occurred_at: "date" in items[i] ? items[i].date + "T15:00:00" : kind === "SELL" ? order.sale_at : order.created_at, operator, operator_user_ids: [1],
  }));
  const execution_rows = events.map((event, i) => ({ ...event, key: String(event.id), order_id: e.id, event_id: event.id,
    category: ["SELL", "REBATE", "PAYMENT"].includes(event.event_type) ? "OUTBOUND" : "INBOUND", action: items[i].action }));
  // 分期售出仅记录成交金额，资金明细按首付和后续实收逐笔入账。
  const finance_rows = execution_rows.filter((row, i) =>
    items[i].value > 0n && !(row.event_type === "SELL" && isInstallment(e)),
  ).map(row => ({
    ...row, type: row.action, direction: row.category === "INBOUND" ? "支出" : "收入",
    pool_id: 1, pool_name: pool.name, flow_no: row.category === "INBOUND"
      ? "ZC" + String(row.id).padStart(5, "0") : "SR" + String(row.id).padStart(5, "0"),
  }));
  return { account, orders: [{ ...order, order_id: e.id, active_consignments: [], rebates: e.rebates, events, cashflows: [],
    operator, operator_user_ids: [1], game_type_snapshot: e.game }], image_previews: {}, image_versions: {}, audit: [],
    finance_summary: { cashflow_income: money(income(e)), total_income: money(income(e)), total_expense: money(e.buy),
      net_amount: money(income(e) - e.buy), rebate_income: money(rebateTotal(e)), recovery_income: "0.00" },
    detail_view: { execution_rows, finance_rows, operation_rows: [], lifecycle: {}, order_notes: [], extras: [],
      parties: [...order.customers.map(c => ({ ...c, entity_type: "customer", display_name: c.name })),
        ...order.counterparties.map(c => ({ ...c, entity_type: "counterparty", display_name: c.name }))] } };
}
