import { expect, it, vi } from "vitest";
import axios from "axios";
import { createGuestAdapter } from "@/shared/api/guest/adapter";
import type { DemoOrder } from "@/shared/api/guest.api";

const sample: DemoOrder[] = [["HS0001", "王者荣耀", "星河", 120, 0, "在库"]];
const open = () => axios.create({ adapter: createGuestAdapter(sample) });

it("游客回收入库和售出联动订单、客户和资金，重新进入时清除改动", async () => {
  const api = open();
  const inventory = async () => (await api.get("/stocks/inventory/ledger")).data;
  const funds = async () => (await api.get("/finance/overview")).data;
  const { data } = await api.post("/orders", {
    order_type: "HS", account_snapshot: { game_account: "模拟账号", game_type: "game_01" },
    initial_buy: { amount: "123.45" }, customer_input: { display_name: "星河" },
  });
  expect(data.order_no).toBe("HS0002");
  expect(await inventory()).toMatchObject({ total: 2, stats: { in_transit_cost: "243.45" } });
  expect(await funds()).toMatchObject({ total_funds: "1000000.00", available: "999756.55" });
  await api.post("/orders/2/stock-sale", { amount: "223.45" });
  expect((await inventory()).total).toBe(1);
  expect((await api.get("/orders/2/cashflow-details")).data.summary).toEqual({
    count_in: 1, count_out: 1, total_in: "223.45", total_out: "123.45",
  });
  expect(await funds()).toMatchObject({ total_funds: "1000100.00", available: "999980.00" });
  expect((await api.get("/customers/1/detail")).data.overview).toMatchObject({ order_count: 2, cumulative_profit: "100.00" });
  expect((await api.get("/orders", { params: { keyword: "模拟账号" } })).data.items[0].status).toBe("COMPLETED");
  await expect(api.post("/orders/2/stock-sale", { amount: "223.45" })).rejects.toThrow("已不在库");
  expect((await open().get("/orders")).data.total).toBe(1);
});

it("游客拒绝员工接口、敏感业务和未知写入", async () => {
  const api = open();
  for (const path of ["/users", "/payroll", "/orders/1/profit-allocations", "/ai-finder", "https://example.invalid/api/orders"]) {
    await expect(api.get(path)).rejects.toMatchObject({ response: { status: 422 } });
  }
  await expect(api.post("/auth/login", {})).rejects.toMatchObject({ response: { status: 422 } });
  expect((await api.get("/orders")).data.total).toBe(1);
});

it("提号按本金与多笔成本入库，资金流水汇总独立于分页", async () => {
  const api = open();
  await api.post("/orders", {
    order_type: "TH", account_snapshot: { game_account: "体验提号", game_type: "game_01" },
    counterparty_input: { display_name: "模拟同行" }, initial_buy: { amount: "100.01" },
    initial_costs: [{ amount: "1.11" }, { amount: "2.22" }],
  });
  expect((await api.get("/counterparties/page")).data.total).toBe(1);
  await api.post("/orders/2/stock-sale", { amount: "203.34" });
  expect((await api.get("/counterparties/1")).data).toMatchObject({
    cumulative_profit: "100.00", orders: [{ profit_recognized: true, profit: "100.00" }],
  });
  expect((await api.get("/cashflows", { params: { order_id: 2, limit: 1 } })).data).toMatchObject({
    total: 4, count_in: 1, count_out: 3, total_in: "203.34", total_out: "103.34",
  });
  expect((await api.get("/finance/overview")).data.total_funds).toBe("1000100.00");
});

it("代挂只计佣金，零佣金也能出库且不生成虚假流水", async () => {
  const api = open();
  for (const id of [2, 3]) {
    await api.post("/orders", {
      order_type: "DG", account_snapshot: { game_account: "寄售" + id, game_type: "game_01" },
    });
    await api.post("/orders/" + id + "/stock-sale", { amount: id === 2 ? "100" : "0", sale_amount: "3200" });
    expect((await api.get("/orders/" + id)).data).toMatchObject({ status: "COMPLETED", sale_amount: "3200.00" });
  }
  expect((await api.get("/cashflows", { params: { accounting_attribute: "DG_REVENUE" } })).data)
    .toMatchObject({ total: 1, total_in: "100.00", total_out: "0.00" });
  expect((await api.get("/cashflows", { params: { order_id: 3 } })).data.total).toBe(0);
  expect((await api.get("/finance/overview")).data.total_funds).toBe("1000100.00");
});

it("模拟押金退回和损失不重复扣余额，余额校准不计经营损益", async () => {
  const api = open();
  const funds = async () => (await api.get("/finance/overview")).data;
  await api.post("/deposits", { amount: "100", ledger_type: "STUDIO" });
  expect(await funds()).toMatchObject({ deposit_held: "100.00", available: "999780.00", total_funds: "1000000.00" });
  await api.post("/deposits/1/returns", { amount: "70" });
  await api.post("/deposits/1/losses", { amount: "30" });
  await expect(api.post("/deposits/1/returns", { amount: "1" })).rejects.toThrow();
  expect(await funds()).toMatchObject({ deposit_held: "0.00", available: "999850.00", total_funds: "999970.00" });
  expect((await api.get("/cashflows/studio-summary")).data.count).toBe(0);
  await api.post("/reconciliations", { statement_balance: "999840" });
  expect((await funds()).available).toBe("999850.00");
  await api.post("/reconciliations/1/calibrate", {});
  expect((await funds()).available).toBe("999840.00");
  expect((await api.get("/reports/data-center")).data.net_profit).toBe("0.00");
});

it("模拟分期结清才计利润，返点在经营和资金明细各只计一次", async () => {
  const seed: DemoOrder[] = Array.from({ length: 1000 }, (_, i) =>
    ["HS" + String(i + 1).padStart(4, "0"), "王者荣耀", "模拟客户", 100, 200, "已售出"]);
  const api = axios.create({ adapter: createGuestAdapter(seed) });
  const report = async () => (await api.get("/reports/order-profit")).data;
  const before = await report();
  const row = (await api.get("/installments")).data.items[0];
  await api.post("/rebates", { source_order_id: row.order_id, rebate_type: "SELL", amount: "5.50" });
  const followups = "/installments/" + row.id + "/followups";
  const promise = (promised_amount: string, previous_id: number | null = null) => api.post(followups, { previous_id,
    result: "承诺还款", promised_on: "2099-01-01", promised_amount, note: "测试多次承诺",
  });
  await promise("80.10");
  await api.post("/installments/" + row.id + "/payments", { amount: "50" });
  await expect(promise("69.91", 1)).rejects.toThrow();
  await promise("69.90", 1);
  expect((await report()).total).toEqual(before.total);
  for (const period_no of [2, 3]) await api.post("/installments/" + row.id + "/payments", { amount: "50", period_no });
  expect((await api.get(followups)).data).toMatchObject([
    { fulfillment: { status: "已履约", paid: "69.90" } },
    { fulfillment: { status: "已履约", paid: "80.10" } },
  ]);
  expect((await report()).total.net_profit).toBe("99955.50");
  const flows = (await api.get("/cashflows", { params: { order_id: row.order_id } })).data;
  expect(flows).toMatchObject({ total_in: "205.50", total_out: "100.00", count_in: 5 });
  await expect(api.get("/reports/commission")).rejects.toThrow();
});

it("游客分期拒绝超期数、非正尾款和冲突首期且不改变库存", async () => {
  const api = open();
  const preview = (periods: number, per_period: string) =>
    api.post("/installments/plan", { sale_amount: "120", periods, per_period });
  await expect(preview(121, "1")).rejects.toThrow("期数");
  await expect(api.post("/installments/plan", { sale_amount: "121", down_payment: "1", periods: 120 }))
    .rejects.toThrow("期数");
  for (const part of ["60", "61"]) await expect(preview(3, part)).rejects.toThrow("最后一期");
  const { data } = await preview(2, "60");
  const schedule = [1, 2].map(period_no => ({ period_no, due_on: "2099-01-01" }));
  const before = (await api.get("/orders/1")).data.status;
  await expect(api.post("/installments/stock-sale", {
    ...data, order_id: 1, first_due_on: "2099-01-02", schedule,
  })).rejects.toThrow("首期");
  await expect(api.post("/installments/stock-sale", {
    ...data, order_id: 1, first_due_on: "", schedule,
  })).rejects.toThrow("首期");
  const sell = (paid_on: string, first: string, second: unknown, down_payment = "20") =>
    api.post("/installments/stock-sale", { ...data, order_id: 1, paid_on, down_payment, first_due_on: first,
      schedule: [{ period_no: 2, due_on: second }, { period_no: 1, due_on: first }] });
  for (const day of ["", "2025-02-29", "2999-01-01"]) {
    await expect(sell(day, "2999-02-01", "2999-03-01")).rejects.toThrow("售出日期");
  }
  await expect(sell("2024-02-29", "2024-02-28", "2024-03-01", "0")).rejects.toThrow("第 1 期到期日不能早于售出日期");
  await expect(sell("2024-02-29", "2024-02-29", "2024-02-28")).rejects.toThrow("第 3 期到期日不能早于售出日期");
  for (const due of ["2024-02-30", "2024-3-1", null, 20240301, "0000-01-01"]) {
    await expect(sell("2024-02-29", "2024-02-29", due)).rejects.toThrow("第 3 期到期日");
  }
  expect((await api.get("/installments")).data.total).toBe(0);
  expect((await api.get("/orders/1/cashflow-details")).data.summary.count_in).toBe(0);
  expect((await api.get("/orders/1")).data.status).toBe(before);
  const terms = { sale_amount: "120", service_fee: "10", periods: 2 };
  const plan = await api.post("/installments/plan", terms);
  await expect(api.post("/installments/stock-sale", {
    ...plan.data, order_id: 1, schedule, per_period_service_fee: "10",
  })).rejects.toThrow("每期服务费与总额不一致");
  const sale = await api.post("/installments/stock-sale", {
    ...plan.data, down_payment: undefined, order_id: 1, paid_on: "2024-02-29", schedule,
  });
  expect(sale.data.per_period_service_fee).toBe("5.00");
  expect(sale.data.schedules.map((row: { period_no: number }) => row.period_no)).toEqual([1, 2]);
  expect(sale.data).toMatchObject({ status: "PENDING", display_status: "ACTIVE", last_payment_pool_id: null });
  const count = async (status: string) => (await api.get("/installments", { params: { status } })).data.total;
  expect(await count("PENDING")).toBe(1);
  expect(await count("ACTIVE")).toBe(1);
  const detail = async () => (await api.get("/orders/1/execution-detail")).data.detail_view;
  expect(await detail()).toMatchObject({
    execution_rows: [{ event_type: "BUY" }, { event_type: "SELL", amount: "120.00" }],
    finance_rows: [{ direction: "支出" }],
  });
  const pay = (expected_revision: string) => api.post("/installments/1/payments", { amount: "65", expected_revision });
  expect((await pay("1")).data.installment).toMatchObject({ status: "ACTIVE", revision: "2", last_payment_pool_id: 1 });
  expect(await count("PENDING")).toBe(0);
  await expect(pay("1")).rejects.toThrow("刷新合约");
  expect((await pay("2")).data.installment.status).toBe("SETTLED");
  expect((await api.get("/orders/1")).data).not.toHaveProperty("last_event_type");
  expect((await detail()).finance_rows).toMatchObject([
    { direction: "支出" }, { event_type: "PAYMENT", amount: "65.00" }, { event_type: "PAYMENT", amount: "65.00" },
  ]);
});

it("游客分期售出、结清、注资和提取利润按同一账本汇总", async () => {
  const api = open();
  const terms = { sale_amount: "200", down_payment: "50", periods: 3, service_fee: "0.01" };
  const { data } = await api.post("/installments/plan", terms);
  expect(data).toMatchObject({ per_period: "50.01", last_period: "49.99" });
  await api.post("/installments/stock-sale", { ...data, order_id: 1,
    paid_on: "2024-02-29", schedule: [1, 2, 3].map(period_no => ({ period_no, due_on: "2027-0" + period_no + "-01" })) });
  expect((await api.get("/finance/overview")).data).toMatchObject({ installment_occupied: "70.00", in_transit_cost: "0.00" });
  expect((await api.get("/orders/1")).data.status).toBe("INSTALLMENT");
  const pay = (amount: string) => api.post("/installments/1/payments", { amount });
  await expect(pay("50.02")).rejects.toThrow("剩余应收");
  const partial = await pay("20.00");
  expect(partial.data.installment).toMatchObject({
    paid_amount: "70.00", remaining_receivable: "130.01", revision: "2",
    next_payment: { period_no: 1, remaining_amount: "30.01" },
  });
  expect(partial.data.installment.schedules[1]).toMatchObject({ status: "PARTIAL", received_amount: "20.00" });
  await expect(pay("30.02")).rejects.toThrow("剩余应收");
  for (const amount of ["30.01", "50.01", "49.99"]) await pay(amount);
  for (const [direction, category, amount] of [["IN", "投资款", "500"], ["OUT", "利润提取", "30"]]) {
    await api.post("/cashflows", { ledger_type: "STUDIO", direction, category, amount });
  }
  const ledger = (await api.get("/reports/capital-ledger")).data;
  for (const direction of ["IN", "OUT"]) {
    const detail = await api.get("/reports/investment-flows", { params: { direction, include_total: true } });
    expect(ledger[direction]).toEqual(detail.data);
    expect(ledger[direction].items).toHaveLength(1);
  }
  expect((await api.get("/reports/investment")).data.total).toEqual({
    operating_profit: "80.01", net_profit: "80.01", investment: "500.00", withdrawal: "30.00",
  });
  expect((await api.get("/finance/overview")).data.available).toBe("1000550.01");
  expect((await api.get("/cashflows/studio-summary")).data.count).toBe(0);
});

it("游客注资不增加可提利润，余额或累计利润不足时不写入模拟流水", async () => {
  const api = open();
  const post = (direction: string, category: string, amount: string) =>
    api.post("/cashflows", { ledger_type: "STUDIO", direction, category, amount });
  await post("IN", "投资款", "500");
  await expect(post("OUT", "利润提取", "0.01")).rejects.toThrow("累计未提取利润");
  await post("IN", "INCOME", "100");
  await post("OUT", "OFFICE", "10.50");
  await expect(post("OUT", "利润提取", "2000000")).rejects.toThrow("账户可用余额");
  const limits = async () => (await api.get("/cashflows/withdrawal-limits", { params: { pool_id: 1 } })).data;
  expect(await limits()).toEqual({ available: "1000469.50", unwithdrawn_profit: "89.50", max_amount: "89.50" });
  await post("OUT", "利润提取", "89.50");
  expect((await limits()).max_amount).toBe("0.00");
  await expect(post("OUT", "利润提取", "0.01")).rejects.toThrow("累计未提取利润");
  expect((await api.get("/reports/investment")).data.total.withdrawal).toBe("89.50");
});

it("游客按预计退回日和账户期间核对明细合计", async () => {
  const api = open();
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.toLocaleDateString("sv-SE");
  };
  for (const [index, offset] of [-1, 0, 7, 8, null].entries()) {
    await api.post("/deposits", { amount: String(index + 1), expected_release_on: offset == null ? null : day(offset) });
  }
  for (const [due, expected] of [["overdue", "1.00"], ["today", "2.00"], ["week", "3.00"], ["missing", "5.00"]]) {
    const { data } = await api.get("/deposits/page", { params: { due, outstanding_only: true, pool_id: 1 } });
    expect(data).toMatchObject({ total: 1, totals: { matched_held: expected }, items: [{ held_as_of_today: expected }] });
  }
  const sorted = await api.get("/deposits/page", { params: { outstanding_only: true, by_due: true, offset: 3 } });
  expect(sorted.data.items.map((row: { id: number }) => row.id)).toEqual([4, 5]);
  expect(sorted.data.totals.matched_held).toBe("15.00");
  const rec = await api.post("/reconciliations", { statement_balance: "0.00", reconciled_on: day(0) });
  for (const [pool_id, end, expected] of [[1, day(0), 1], [2, day(0), 0], [1, day(-1), 0]] as const) {
    const { data } = await api.get("/reconciliations/page", { params: { pool_id, start: day(-2), end, state: "open", offset: 5 } });
    expect(data).toMatchObject({ items: [], total: expected, totals: { open: expected },
      open_difference: expected ? rec.data.difference.replace(/^-/, "") : "0.00" });
  }
});

it("游客按合约编号精确筛选，逾期提醒和下一期随收款更新", async () => {
  const api = open();
  const { data } = await api.post("/installments/plan", { sale_amount: "200", down_payment: "50", periods: 2 });
  const sale = await api.post("/installments/stock-sale", { ...data, order_id: 1, paid_on: "2000-12-01",
    customer_input: { role: "BUYER", display_name: "分期买家" },
    schedule: ["2001-01-01", "2099-01-01"].map((due_on, i) => ({ period_no: i + 1, due_on })) });
  expect(sale.data.schedules).toMatchObject([
    { period_no: 0, due_on: "2000-12-01", due_amount: "50.00", received_amount: "50.00", remaining_amount: "0.00", status: "PAID" },
    { period_no: 1, due_amount: "75.00" },
    { period_no: 2, due_amount: "75.00" },
  ]);
  expect(sale.data).toMatchObject({ paid_amount: "50.00", remaining_receivable: "150.00", first_due_on: "2001-01-01" });
  expect((await api.get("/orders/1")).data).not.toHaveProperty("last_event_amount");
  expect((await api.get("/orders/1/execution-detail")).data.detail_view).toMatchObject({
    execution_rows: [{ event_type: "BUY" }, { event_type: "SELL", amount: "200.00" }, { event_type: "PAYMENT", amount: "50.00" }],
    finance_rows: [{ direction: "支出" }, { direction: "收入", amount: "50.00" }],
  });
  await expect(api.post("/installments/1/payments", { amount: "1", period_no: true })).rejects.toThrow("期次");
  for (const paid_on of ["2000-11-30", "2999-01-01", "2001-02-29", ""]) {
    await expect(api.post("/installments/1/payments", { amount: "1", paid_on })).rejects.toThrow("收款日期");
  }
  const buyer = async () => (await api.get("/customers/2/detail")).data;
  expect(await buyer()).toMatchObject({
    customer: { display_name: "分期买家" }, overview: { overdue_period_count: 1, installment_paid_total: "50.00" },
    installments: [{ first_due_on: "2001-01-01", overdue_periods: 1 }],
  });
  const get = async (path: string, inst_no: string, status?: string) =>
    (await api.get(path, { params: { inst_no, status } })).data;
  expect.soft((await get("/installments", "FQ0000")).total).toBe(0);
  expect.soft(await get("/installments/totals", "FQ0000")).toMatchObject({ total_count: 0, reminders: { OVERDUE: { count: 0 } } });
  expect.soft((await get("/installments", "FQ00001", "ACTIVE")).total).toBe(0);
  expect.soft((await get("/installments", "FQ00001", "OVERDUE")).items[0]).toMatchObject({
    display_status: "OVERDUE", next_payment: { is_overdue: true },
  });
  expect.soft(await get("/installments/totals", "FQ00001")).toMatchObject({ overdue_count: 1, reminders: { OVERDUE: { amount: "75.00" } } });
  await api.post("/installments/1/payments", { amount: "75" });
  expect((await buyer()).overview).toMatchObject({ overdue_period_count: 0, installment_paid_total: "125.00" });
  expect((await get("/installments", "FQ00001", "ACTIVE")).items[0].next_payment).toMatchObject({ period_no: 2, is_overdue: false });
  await api.post("/installments/1/payments", { amount: "75" });
  const report = await api.get("/reports/order-profit", { params: { from: "2000-12-01", to: "2000-12-31" } });
  expect(report.data).toMatchObject({ count: 1, items: [{ sale_date: "2000-12-01" }], total: { net_profit: "80.00" } });
});

async function collectionDemo() {
  const api = open();
  const terms = { sale_amount: "200", down_payment: "50", periods: 1 };
  const { data } = await api.post("/installments/plan", terms);
  await api.post("/installments/stock-sale", { ...data, order_id: 1, paid_on: "2025-01-01",
    schedule: [{ period_no: 1, due_on: "2025-02-01" }] });
  const path = "/installments/1/followups";
  return {
    add: (fields: object) => api.post(path, { result: "承诺还款", note: "跟进", previous_id: null, ...fields }),
    pay: (amount: string, paid_on?: string) => api.post("/installments/1/payments", { amount, paid_on }),
    history: async () => (await api.get(path)).data,
  };
}

it("游客跨天按实际登记日判断失约，补录收款只压减可催余额，重新约期按顺序抵扣", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2027, 2, 1, 10));
    const c = await collectionDemo();
    await c.add({ promised_on: "2027-03-01", promised_amount: "100" });
    await c.add({ previous_id: 1, promised_on: "2027-03-06", promised_amount: "50" });
    await c.pay("20", "2027-02-28");
    await c.pay("30");
    expect(await c.history()).toMatchObject([
      { fulfillment: { paid: "0.00", remaining: "30.00" } },
      { fulfillment: { status: "部分履约", paid: "30.00", remaining: "70.00" } },
    ]);
    vi.setSystemTime(new Date(2027, 2, 2, 10));
    expect((await c.history())[1].fulfillment.status).toBe("已失约");
    await expect(c.add({ previous_id: 2, rescheduled_from: 1, promised_on: "2027-03-01", promised_amount: "70" }))
      .rejects.toMatchObject({ response: { status: 422 } });
    await expect(c.add({ previous_id: 2, rescheduled_from: 1, promised_on: "2027-03-04", promised_amount: "100" }))
      .rejects.toMatchObject({ response: { status: 409 } });
    await c.add({ previous_id: 2, rescheduled_from: 1, promised_on: "2027-03-04", promised_amount: "70" });
    await c.pay("40");
    expect(await c.history()).toMatchObject([
      { fulfillment: { paid: "10.00", remaining: "60.00" } },
      { fulfillment: { status: "无需催收", paid: "30.00", remaining: "0.00" } },
      { fulfillment: { status: "已重新约期", paid: "30.00" } },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("游客拒绝旧版催收表单及普通跟进夹带承诺字段，失败不追加记录", async () => {
  const c = await collectionDemo();
  await c.add({ result: "已联系" });
  await expect(c.add({ result: "未接通" })).rejects.toMatchObject({ response: { status: 409 } });
  for (const extra of [{ promised_on: "2099-01-01" }, { promised_amount: "1" }, { rescheduled_from: 1 }]) {
    await expect(c.add({ result: "已联系", previous_id: 1, ...extra })).rejects.toMatchObject({ response: { status: 422 } });
  }
  expect(await c.history()).toHaveLength(1);
});

it("游客订单超过九千九百九十九条后继续使用原前缀递增", async () => {
  const seed = Array.from({ length: 9999 }, (_, index): DemoOrder =>
    [`HS${String(index + 1).padStart(4, "0")}`, "王者荣耀", "星河", 120, 0, "在库"]);
  const api = axios.create({ adapter: createGuestAdapter(seed) });
  const { data } = await api.post("/orders", {
    order_type: "HS", account_snapshot: { game_account: "跨位账号", game_type: "game_01" },
    initial_buy: { amount: "123.45" }, customer_input: { display_name: "星河" },
  });
  expect(data.order_no).toBe("HS10000");
});
