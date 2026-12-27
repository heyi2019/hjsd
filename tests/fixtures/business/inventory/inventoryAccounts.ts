// 只共享账号基础字段。已售账号在写入场景来自提号，在 Deep 场景来自回收。
export const waitingAccount = {
  id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1",
  status: "WAITING", inventory_type: "RECOVERY", cost_amount: "100.00", buy_date: "2026-10-01",
  created_by: "admin", created_at: "2026-10-01T09:30:00",
};

export const soldAccount = {
  id: 2, game_account: "acc-2", status: "SOLD", cost_amount: "200.00", buy_date: "2026-10-02",
  created_by: "admin", created_at: "2026-10-02T09:30:00",
};
