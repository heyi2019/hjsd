import { defaultDaySchedule } from "../../lib/daySchedule";

export const guestUser = {
  id: 1, username: "guest", display_name: "体验访客", role: "GUEST", is_active: true,
  permissions: ["order.read", "order.create", "inventory.read", "inventory.sale", "order.sale", "finance.order.event.post",
    "report.read", "installment.read", "rebate.read", "order.event.post", "deposit.read", "deposit.read.studio",
    "deposit.post", "deposit.release", "deposit.loss", "reconciliation.read", "reconciliation.create",
    "reconciliation.calibrate", "reconciliation.resolve", "studio.read", "studio.create", "investment.read", "studio.invest", "studio.withdraw", "cashflow.read.studio", "customer.read", "counterparty.read", "finance.center", "cashflow.read", "finance.overview.read", "finance.read", "finance.detail.read"],
};
export const games = ["王者荣耀", "和平精英", "无畏契约", "英雄联盟"].map((name, i) => ({
  id: i + 1, value: "game_0" + (i + 1), name, is_default: !i, is_active: true, sort_order: i, channel_regions: [{ value: "demo", label: "模拟区服" }],
}));
export const pool = { id: 1, code: "pool_01", name: "模拟资金账户", is_default: true, status: "ACTIVE" };
export const types = [
  { code: "HS", name: "回收", business_mode: "SELF", business_type: "RECOVERY", sale: "SALEREC" },
  { code: "TH", name: "提号", business_mode: "DISTRIBUTION", business_type: "PICKUP", sale: "SALETH" },
  { code: "DG", name: "代挂", business_mode: "DISTRIBUTION", business_type: "CONSIGNMENT", sale: "SALEDG" },
].map((type, i) => ({ ...type, id: i + 1, is_active: true, is_zero_principal: type.code === "DG",
  sequence_prefix: type.code, sequence_key: "ORDER_" + type.code, sort_order: i + 1 }));

// 仅配置体验中可保存的字段，避免收集密码、联系方式或真实凭证。
const forms: Record<string, string[][]> = {
  HS: [
    ["customer_id", "客户", "PARTICIPANT", "SELECT"],
    ["game_type", "游戏类型", "ACCOUNT_PRODUCT", "SELECT"],
    ["game_account", "游戏账号", "ACCOUNT_PRODUCT", "TEXT"],
    ["business_responsible_ids", "回收操作人", "ACCOUNT_PRODUCT", "MULTI_SELECT"],
    ["recovery_price", "回收金额", "FINANCE", "NUMBER"],
    ["payment_pool_id", "资金账户", "FINANCE", "SELECT"],
  ],
  SALEREC: [
    ["delivery_responsible_ids", "交付负责人", "DELIVER", "MULTI_SELECT"],
    ["amount", "售出金额", "FINANCE", "NUMBER"],
    ["pool_id", "资金账户", "FINANCE", "SELECT"],
  ],
};

for (const type of types.slice(1)) {
  const pickup = type.code === "TH";
  forms[type.code] = [
    ...forms.HS.filter(([key]) => ["game_type", "game_account"].includes(key)),
    ["business_responsible_ids", type.name + "操作人", "ACCOUNT_PRODUCT", "MULTI_SELECT"],
    ...(pickup ? [["th_purchase_amount", "提号金额", "FINANCE", "NUMBER"], ["payment_pool_id", "资金账户", "FINANCE", "SELECT"]]
      : [["customer_id", "寄售客户", "PARTICIPANT", "SELECT"]]),
  ];
  forms[type.sale] = forms.SALEREC.map(field => !pickup && field[0] === "amount"
    ? ["amount", "代挂佣金", "FINANCE", "NUMBER"] : field);
}
for (const scope of ["SALEREC", "SALETH"]) {
  forms[scope].push(["payment_method", "付款方式", "FINANCE", "SELECT"], ["down_payment", "首付金额", "FINANCE", "NUMBER"],
    ["periods", "分期期数", "FINANCE", "NUMBER"], ["per_period", "每期金额", "FINANCE", "NUMBER"],
    ["per_period_service_fee", "每期服务费", "FINANCE", "NUMBER"]);
}
const financeFields: Record<string, string> = {
  STUDIOEXP: "pool_id:资金账户 amount:金额 occurred_on:日期 direction:收支 category:科目",
  INVREBATE: "rebate_type:返点类型 amount:返点金额 pool_id:资金账户 collected_on:收款日期",
  INSTPAY: "amount:本次实收 pool_id:资金账户 paid_on:收款日期",
  FUNDDEPOSIT: "pool_id:资金账户 amount:押金金额 paid_on:支付日期 ledger_type:账簿",
  FUNDRELEASE: "amount:退回金额 released_on:释放日期",
  FUNDLOSS: "amount:损失金额 lost_on:损失日期 reason:损失原因 category:费用分类",
  FUNDRECON: "pool_id:资金账户 reconciled_on:对账日期 statement_balance:账面余额",
};
for (const [scope, fields] of Object.entries(financeFields)) {
  forms[scope] = (fields + " operator_user_ids:操作人").split(" ").map(pair => {
    const [key, label] = pair.split(":");
    return [key, label, "FINANCE", key.endsWith("_on") ? "DATE" : ["amount", "statement_balance"].includes(key) ? "NUMBER" : "SELECT"];
  });
}
const dictionaries = [
  ["STUDIO_EXPENSE_ITEM", "OFFICE", "办公费用"], ["STUDIO_INCOME_ITEM", "INCOME", "工作室收入"],
  ["SUPPLIER_SOURCE", "demo", "模拟供货渠道"], ["COUNTERPARTY_TYPE", "PEER", "同行"],
  ["COUNTERPARTY_STATUS", "ACTIVE", "正常"],
  ["BUSINESS_PERIOD", "start_day", "16"], ["INTERMEDIARY_PLATFORM", "demo", "模拟平台"],
  ["INTERMEDIARY_TYPE", "demo", "普通"], ["COMPENSATION_TYPE", "demo", "模拟包赔"],
  ["CUSTOMER_SOURCE", "demo", "模拟渠道"], ["CUSTOMER_STATUS", "ACTIVE", "正常"],
  ["DELIVERY_MODE", "CUSTOMER_SELF", "客户自行换绑"], ["LEAD_STATUS", "OPEN", "待跟进"],
  ["LEAD_TYPE", "FIND_ACCOUNT", "找号"], ["INVENTORY_TYPE", "RECOVERY", "回收"],
].map(([code, value, label]) => ({ code, label, group: "BUSINESS", options: [{ value, label, is_default: code.startsWith("STUDIO_") }] }));
dictionaries.find(item => item.code === "INVENTORY_TYPE")!.options = types.map(t => ({ is_default: false, value: t.business_type, label: t.name }));
const omitted = ["supplier_phone", "supplier_wechat", "supplier_qq", "supplier_contact_name",
  "dg_customer_phone", "dg_customer_wechat", "dg_customer_qq", "dg_customer_contact","game_password", "camp_account", "channel_region", "has_secondary", "wallet_realname",
  "bound_phone", "bound_phone_owner", "intermediary_type", "intermediary_platform", "compensation_type",
  "customer_phone", "customer_wechat", "customer_qq", "customer_contact_name", "proof_images", "business_proof_images"];

export function reference(path: string, scope: string) {
  if (path === "order-form-fields") return [...(forms[scope] ?? []), ...omitted.map(key => [key, key, "DELIVER", "TEXT"])].map(([field_key, label, section, field_type], i) => ({
    id: i + 1, order_type_code: scope, field_key, label, section, field_type, required: !["customer_id", "per_period_service_fee"].includes(field_key),
    is_active: !omitted.includes(field_key), sort_order: i, options: field_key === "payment_method" ?
      [{ value: "FULL", label: "全款" }, { value: "INSTALLMENT", label: "分期" }] : [],
  }));
  if (path.startsWith("option-sets/")) return dictionaries.find(item => item.code === path.slice(12)) ?? { code: path.slice(12), options: [] };
  const resources: Record<string, unknown> = {
    "workbench/day-schedule": { schedule: defaultDaySchedule },
    "auth/me": guestUser, "users/options": [guestUser], "game-types": games, pools: [pool],
    "order-types": types, "option-sets": { items: dictionaries }, "list-columns": [],
    "order-form-fields/device-layouts": {}, "order-form-fields/section-layouts": {}, "order-form-fields/section-labels": {},
    "order-form-fields/scopes": types.flatMap(t => [{ code: t.code, label: t.name }, { code: t.sale, label: t.name + "售出" }]),
    "notifications/inbox": { items: [], next_cursor: null }, attachments: { items: [] }, "attachments/proofs": { items: [] },
  };
  return Object.prototype.hasOwnProperty.call(resources, path) ? resources[path] : undefined;
}
