import { writeFile } from "node:fs/promises";
import { expect, type APIRequestContext, type TestInfo } from "@playwright/test";

const base = process.env.ERP_E2E_API_BASE!;
const headers = { "X-Dev-User": "admin" };
type Flow = { id: number; direction: "IN" | "OUT"; order_id: number; pool_id: number; amount: string };
export type Order = { id: number; order_no: string };
export type Payment = [Flow["direction"], string];

// 测试独立按分对账，不复用页面及服务端的汇总函数。
function cents(value: string) {
  expect(String(value)).toMatch(/^-?\d+(?:\.\d{1,2})?$/);
  const [whole, fraction = ""] = String(value).replace(/^-/, "").split(".");
  return BigInt(whole + fraction.padEnd(2, "0").slice(0, 2)) * (String(value).startsWith("-") ? -1n : 1n);
}

function money(value: bigint) {
  const amount = (value < 0n ? -value : value).toString().padStart(3, "0");
  return (value < 0n ? "-" : "") + amount.slice(0, -2) + "." + amount.slice(-2);
}

export async function orderChecks(request: APIRequestContext, info: TestInfo) {
  async function evidence(stage: string, data: unknown) {
    const path = info.outputPath(stage + ".json");
    await writeFile(path, JSON.stringify(data, null, 2));
    await info.attach(stage, { path, contentType: "application/json" });
  }
  async function read(path: string) {
    const result = await request.get(base + path, { headers, maxRetries: 1 });
    expect(result.status(), path + " " + result.status()).toBe(200);
    return result.json();
  }
  const pools = await read("/pools");
  const poolId = pools.find((row: { name: string }) => row.name === "投资款荷包").id;
  const balance = async () => {
    const rows = (await read("/pools/balances")).items;
    return cents(rows.find((item: { pool_id: number }) => item.pool_id === poolId)?.cash_balance ?? "0.00");
  };
  const start = await balance();
  const allocation = (order: Order) => read("/orders/" + order.id + "/profit-allocations");

  async function check(order: Order, account: string, stage: string, payments: Payment[], sold: boolean) {
    const path = "/orders/" + order.id;
    const [ledger, cash, stock, report, detail, current] = await Promise.all([
      read(path + "/ledger-row"), read("/cashflows?order_id=" + order.id),
      read("/stocks/inventory/ledger?keyword=" + encodeURIComponent(account)),
      read("/reports/order-profit"), read(path), balance(),
    ]);
    const flows: Flow[] = cash.items.sort((a: Flow, b: Flow) => a.id - b.id);
    const sum = (direction: Flow["direction"]) => payments.reduce((total, [kind, amount]) =>
      kind === direction ? total + cents(amount) : total, 0n);
    const income = sum("IN");
    const cost = sum("OUT");
    const net = income - cost;
    expect(flows.map(f => [f.direction, f.amount, f.order_id, f.pool_id]), stage).toEqual(
      payments.map(([direction, amount]) => [direction, amount, order.id, poolId]));
    expect(money(current - start), stage).toBe(money(net));
    expect(ledger).toMatchObject({
      id: order.id, order_no: order.order_no, account_game_account: account,
      account_status: sold ? "SOLD" : "WAITING", status: sold ? "COMPLETED" : "ACTIVE",
      profit_allocation_allowed: sold,
    });
    expect(detail.events.filter((e: { event_type: string }) => e.event_type === "SELL"))
      .toHaveLength(payments.filter(([d]) => d === "IN").length);
    expect(stock.total).toBe(sold ? 0 : 1);
    if (!sold) expect(stock.items[0].order.id).toBe(order.id);
    expect(cents(stock.stats.in_transit_cost)).toBe(sold ? 0n : -net);
    const rows = report.items.filter((row: { order_id: number }) => row.order_id === order.id);
    expect(rows).toHaveLength(sold ? 1 : 0);
    if (sold) {
      const row = rows[0];
      expect([row.income, row.cost, row.net_profit, row.rebate].map(cents)).toEqual([income, cost, net, 0n]);
    }
    const record = { stage, order: order.order_no, status: ledger.status, stock: stock.total,
      transit: stock.stats.in_transit_cost, flows: payments, balanceDelta: money(current - start),
      profit: rows[0]?.net_profit ?? null, saleDate: rows[0]?.sale_date ?? null };
    await evidence(stage, record);
    return money(net);
  }

  async function verifySplit(order: Order, expected: string) {
    const saved = await allocation(order);
    expect(saved.order_profit).toBe(expected);
    expect(saved.items.length).toBeGreaterThan(0);
    expect(saved.needs_adjustment).toBe(false);
    const totals: { allocation_amount: string }[] = Object.values(saved.totals_by_type);
    expect(money(totals.reduce((s, row) => s + cents(row.allocation_amount), 0n))).toBe(expected);
    await evidence("分润", saved.totals_by_type);
  }

  return { check, allocation, verifySplit, remaining: (rate: string) => money(10000n - cents(rate)) };
}
