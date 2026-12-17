import { expect, type APIRequestContext } from "@playwright/test";
import { orderParticipant } from "../support/order-participant";
import { fundingAccount } from "../support/funding-account";

/** 通过正常业务接口建单，合约动作由后端状态决定。仅供隔离的 E2E 库使用。 */
export async function createModalOrders(request: APIRequestContext) {
  const base = process.env.ERP_E2E_API_BASE;
  if (!base || process.env.HEIJIN_EPHEMERAL_E2E !== "1") throw new Error("需要独立弹窗验收测试库");
  const admin = { "X-Dev-User": "admin" };
  const day = "2026-10-17";
  const poolId = await fundingAccount(request, base);
  const post = async (path: string, data: object) => {
    const response = await request.post(base + path, {
      headers: { ...admin, "Idempotency-Key": crypto.randomUUID() }, data,
    });
    expect(response.ok(), path + " " + await response.text()).toBeTruthy();
    return response.json();
  };
  async function create(kind: "库存" | "寄售" | "售出" | "逾期" | "结清") {
    const type = kind === "寄售" ? "DG" : "HS";
    const account = `验收${kind}-${crypto.randomUUID().slice(0, 8)}`;
    const { id, order_no } = await post("/orders", {
      order_type: type, ...orderParticipant(type), trade_date: day,
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: account, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
    });
    const event = (data: object) => post(`/orders/${id}/events`, { occurred_on: day, operator_user_ids: [1], ...data });
    if (type === "DG") {
      await event({ event_type: "OPERATE", operation_type: "CONSIGNMENT",
        form_extra: { consignment_platforms: ["千寻"], listed_at: day + "T10:00:00" } });
    } else {
      await event({ event_type: "BUY", amount: "100", pool_id: poolId });
      if (kind === "售出") await event({ event_type: "SELL", amount: "600", pool_id: poolId });
    }
    return { id: Number(id), number: String(order_no), account };
  }
  const stock = await create("库存");
  await post("/rebates", { source_order_id: stock.id, rebate_type: "BUY", amount: "5.00",
    collected_on: day, operator_user_ids: [1], pool_id: poolId });
  const listed = await create("寄售");
  const sold = await create("售出");
  const contract = async (kind: "逾期" | "结清") => {
    const order = await create(kind);
    const { id, inst_no } = await post("/installments/stock-sale", {
      order_id: order.id, principal: "200", down_payment: "0", periods: 1, per_period: "200",
      first_due_on: day, paid_on: day,
    });
    if (kind === "结清") {
      await post(`/installments/${id}/payments`, {
        paid_on: day, amount: "200", period_no: 1, pool_id: poolId, operator_user_ids: [1],
      });
    }
    return { ...order, contract: String(inst_no) };
  };
  return { stock, listed, sold, due: await contract("逾期"), settled: await contract("结清") };
}

export type ModalOrders = Awaited<ReturnType<typeof createModalOrders>>;
