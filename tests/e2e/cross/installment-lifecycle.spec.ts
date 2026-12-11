import { orderParticipant } from "../support/order-participant";
import { test, expect } from "@playwright/test";

/**
 * installments 包（HS-01 分期合约域）功能流 E2E（真实后端联调）。
 *
 * C 档「以功能为纲」第二步：按真实代码包建功能流，验证业务行为与状态机，
 * 而非逐字段断言。本文件覆盖 business-write.spec.ts 未触及的分期合约特有规则：
 *   1) DG/代挂不能分期的 HTTP 契约；
 *   2) 未结清合约取消退款及已结清合约拒绝取消。
 * 金额与状态机由后端 test_flow_installment.py 覆盖，提前结清由
 * finance/other-integration.spec.ts 的真实页面流程及后端测试覆盖。
 *
 * 约定与 orders-lifecycle.spec.ts 一致：直连 /api，X-Dev-User 模拟用户，
 * 默认 8123，由 ERP_E2E_API_BASE 覆盖（Playwright 跑时指向独立 e2e 库 8124）。
 */

const apiBase = () => process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";
const ADMIN = { "X-Dev-User": "admin" };
const TRADE_DATE = "2026-10-17";

/** Decimal 在 JSON 里序列化为字符串或数字，统一转 number 比较金额口径。 */
const money = (v: unknown): number => Number(String(v));

async function receiptPoolId(request: any): Promise<number> {
  const response = await request.get(`${apiBase()}/pools`, { headers: ADMIN });
  expect(response.status()).toBe(200);
  const pool = (await response.json()).find((item: { status: string }) => item.status === "ACTIVE");
  expect(pool).toBeTruthy();
  return pool.id;
}

/** 建 HS 回收单并入库（BUY 事件），返回 order id。 */
async function createBoughtHsOrder(request: any): Promise<number> {
  const orderRes = await request.post(`${apiBase()}/orders`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: TRADE_DATE,
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-installment-${Date.now()}`, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    },
  });
  expect(orderRes.status(), "建 HS 单失败").toBe(201);
  const orderId = (await orderRes.json()).id as number;

  const buyRes = await request.post(`${apiBase()}/orders/${orderId}/events`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { event_type: "BUY", amount: "1200.00", occurred_on: TRADE_DATE },
  });
  expect(buyRes.status(), "BUY 入库事件失败").toBe(201);
  return orderId;
}

test("业务规则：DG/代挂订单不允许建分期（仅全款）", async ({ request }) => {
  const base = apiBase();
  const orderRes = await request.post(`${base}/orders`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_type: "DG", ...orderParticipant("DG"), trade_date: TRADE_DATE,
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-installment-dg-${Date.now()}`, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    },
  });
  expect(orderRes.status()).toBe(201);
  const orderId = (await orderRes.json()).id as number;

  const instRes = await request.post(`${base}/installments/stock-sale`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_id: orderId,
      contract_type: "STOCK_SALE",
      principal: "1200.00",
      down_payment: "0.00",
      periods: 3,
      per_period: "400.00",
      first_due_on: TRADE_DATE,
      paid_on: TRADE_DATE,
    },
  });
  // 代挂仅全款，建分期应被拒（4xx）
  expect(instRes.status(), "DG 建分期应被拒").toBeGreaterThanOrEqual(400);
  expect(instRes.status()).toBeLessThan(500);

});

test("分期独有动作：未结清分期可取消并冲销", async ({ request }) => {
  const base = apiBase();
  const orderId = await createBoughtHsOrder(request);

  const instRes = await request.post(`${base}/installments/stock-sale`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_id: orderId,
      contract_type: "STOCK_SALE",
      principal: "1200.00",
      down_payment: "0.00",
      periods: 3,
      per_period: "400.00",
      first_due_on: TRADE_DATE,
      paid_on: TRADE_DATE,
    },
  });
  expect(instRes.status()).toBe(201);
  const instId = (await instRes.json()).id as number;

  // 收 1 期后再取消（未结清状态）
  const p1 = await request.post(`${base}/installments/${instId}/payments`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { pool_id: await receiptPoolId(request), operator_user_ids: [1], amount: "400.00", paid_on: TRADE_DATE, period_no: 1 },
  });
  expect(p1.status()).toBe(200);
  const pools = await (await request.get(`${base}/pools`, { headers: ADMIN })).json();
  const refundPool = pools.find((pool: { status: string }) => pool.status === "ACTIVE");
  expect(refundPool).toBeTruthy();

  const cancel = await request.post(`${base}/installments/${instId}/cancel`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { operator_user_ids: [1], cancelled_on: TRADE_DATE, reason: "E2E 取消冲销验证", refund_amount: "400", refund_pool_id: refundPool.id },
  });
  expect(cancel.status(), "取消分期失败").toBe(200);
  const cancelBody = await cancel.json();
  expect(money(cancelBody.refund_amount)).toBe(400);
  expect(cancelBody).not.toHaveProperty("reversed_amount");
  expect(cancelBody.order_status, "取消后订单状态应回退").not.toBe("COMPLETED");

});

test("业务规则：已结清分期不可取消（终态约束）", async ({ request }) => {
  const base = apiBase();
  const orderId = await createBoughtHsOrder(request);

  const instRes = await request.post(`${base}/installments/stock-sale`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: {
      order_id: orderId,
      contract_type: "STOCK_SALE",
      principal: "1200.00",
      down_payment: "0.00",
      periods: 3,
      per_period: "400.00",
      first_due_on: TRADE_DATE,
      paid_on: TRADE_DATE,
    },
  });
  expect(instRes.status()).toBe(201);
  const instId = (await instRes.json()).id as number;

  // 全额收款 → 分期进入 SETTLED（终态）；用 PaymentResult.installment 取最新状态
  let paidInst: any;
  for (const period_no of [1, 2, 3]) {
    const p = await request.post(`${base}/installments/${instId}/payments`, {
      headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
      data: { pool_id: await receiptPoolId(request), operator_user_ids: [1], amount: "400.00", paid_on: TRADE_DATE, period_no },
    });
    expect(p.status()).toBe(200);
    paidInst = (await p.json()).installment;
  }
  expect(paidInst.status).toBe("SETTLED");

  // 已结清（终态）→ 取消应被拒
  const cancel = await request.post(`${base}/installments/${instId}/cancel`, {
    headers: { ...ADMIN, "Idempotency-Key": crypto.randomUUID() },
    data: { operator_user_ids: [1], cancelled_on: TRADE_DATE, reason: "E2E 终态校验", refund_amount: "0" },
  });
  expect(cancel.status(), "已结清分期取消应被拒").toBe(409);

});
