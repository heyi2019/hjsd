import { buildCustomerDraft } from "../../forms/customerDraft";
import { today } from "../../../../shared/lib/format";
import { isConditionActive } from "../../../../shared/forms/configurable-field/rules";
import type { FieldConfigMap } from "../../../../shared/forms/configurable-field/context";
import { optionHasBehavior } from "../../../../shared/lib/optionSets";
import type { BusinessOrderType } from "../../../../shared/api/types/orders";
import type { ordersApi } from "../../../../shared/api/orders-api/orders";

/** 建单表单值。字段由后端表单配置驱动，故保持 Record 形态。 */
type Values = Record<string, unknown>;

export function validatePartyContact(values: Values, orderType: BusinessOrderType) {
  const isTh = orderType === "TH";
  const isDg = orderType === "DG";
  const prefix = isTh ? "supplier_" : isDg ? "dg_customer_" : "customer_";
  const nicknameField = `${prefix}nickname`;
  const contactFields = isDg
    ? ["dg_customer_contact", "dg_customer_phone", "dg_customer_wechat", "dg_customer_qq"]
    : [`${prefix}contact_name`, `${prefix}phone`, `${prefix}wechat`, `${prefix}qq`];
  const partyName = isTh ? values[nicknameField] : buildCustomerInput({ values, isRecovery: !isDg, isDg })?.display_name;
  if (!String(partyName ?? "").trim() && contactFields.some((key) => String(values[key] ?? "").trim())) {
    const party = isTh ? "counterparty" : "customer";
    const creating = values[`${party}_mode`] === "new";
    const field = creating ? [`${party}_input`, "display_name"] : `${party}_id`;
    const label = isTh ? "供货方" : "客户";
    const message = creating ? `已填写联系方式，请补充${label}名称` : `已填写联系方式，请选择${label}`;
    return { field, message };
  }
}

/** 将建单表单和字段配置转换为订单创建请求。 */
export function buildCreateOrderPayload(values: Values, config: FieldConfigMap, orderType: BusinessOrderType, businessDate = today()): Parameters<typeof ordersApi.create>[0] {
  const isRecovery = orderType === "HS";
  const isTh = orderType === "TH";
  const isDg = orderType === "DG";
  const { accountExtraValues, orderFormExtra } = splitFormExtra(values, config);
  const resolvedCustomerSource = resolveCustomerSource(values, isDg);
  const customer = buildCustomerInput({ values, isRecovery, isDg });
  if (!customer && !isTh && resolvedCustomerSource) {
    orderFormExtra[isDg ? "dg_customer_source" : "customer_source"] = resolvedCustomerSource;
  }
  return {
    order_type: orderType,
    trade_date: businessDate,
    account_snapshot: buildAccountSnapshot(values, accountExtraValues),
    ...(config.business_proof_images?.is_active && !config.business_proof_images.is_custom
      && Array.isArray(values.business_proof_images) && values.business_proof_images.length
      ? { business_proof_images: values.business_proof_images as string[] } : {}),
    ...((isRecovery || isTh) && config.proof_images?.is_active && !config.proof_images.is_custom
      && Array.isArray(values.proof_images) && values.proof_images.length
      ? { proof_images: values.proof_images as string[] } : {}),
    confirm_repurchase: false,
    note: buildOrderNote(values, { isRecovery, isTh, isDg }),
    customer_input: customer,
    ...(!customer && !isTh && resolvedCustomerSource
      ? { customer_note: String(values[isDg ? "dg_note" : "note"] ?? "") } : {}),
    counterparty_input: buildCounterpartyInput({ values, isTh }),
    initial_buy: buildInitialBuy(values, isRecovery, isTh, businessDate),
    initial_costs: buildInitialCosts(values, isRecovery, isTh, businessDate),
    form_extra: Object.keys(orderFormExtra).length ? orderFormExtra : undefined,
  };
}

/** 账号自定义字段（ACCOUNT_PRODUCT）归集到 account_snapshot，其余留在订单 form_extra。 */
export function splitFormExtra(values: Values, config: FieldConfigMap) {
  const formExtra = (values.form_extra as Record<string, unknown> | undefined) ?? {};
  // 表单会保留已卸载控件的草稿，隐藏后不能把旧值或默认值写入账号或订单。
  const visibleEntries = Object.entries(formExtra).filter(([key]) => {
    const condition = config[key]?.required_when;
    if (!config[key]?.is_custom || !(condition?.hide_when_unmet || condition?.readonly_when_unmet)) return true;
    const dependencies: Values = {};
    for (const { field } of condition.second ? [condition, condition.second] : [condition]) {
      dependencies[field] = values[field] === undefined ? formExtra[field] : values[field];
    }
    return isConditionActive(condition, dependencies);
  });
  const hasValue = (value: unknown) => value !== undefined
    && value !== null
    && value !== ""
    && !(Array.isArray(value) && value.length === 0);
  const accountExtraKeys = new Set(
    Object.values(config)
      .filter((field) => field.is_custom && field.is_active && field.section === "ACCOUNT_PRODUCT")
      .map((field) => field.field_key),
  );
  const accountExtraValues = Object.fromEntries(
    visibleEntries.filter(([key, value]) => accountExtraKeys.has(key) && hasValue(value)),
  );
  const orderFormExtra = Object.fromEntries(
    visibleEntries.filter(([key, value]) => !accountExtraKeys.has(key) && hasValue(value)),
  );
  for (const key of ["business_responsible_ids", "delivery_responsible_ids"]) {
    const responsibleIds = Array.isArray(values[key])
      ? values[key].filter((id): id is number => typeof id === "number")
      : [];
    if (responsibleIds.length > 0) orderFormExtra[key] = responsibleIds;
  }
  // 交付信息随订单持久化：交易平台 / 中介类型 / 包赔类型 / 手机号绑定人。
  // 与 delivery_responsible_ids 同口径写入 form_extra，供订单详情回显
  // （账号实体与 account_snapshot 均未回传 bound_phone_owner，详情改读 extra_values）。
  for (const key of ["intermediary_platform", "intermediary_type", "compensation_type", "bound_phone_owner"]) {
    const v = values[key];
    if (v !== undefined && v !== null && v !== "") orderFormExtra[key] = v;
  }
  if (optionHasBehavior("INTERMEDIARY_PLATFORM", values.intermediary_platform, "OTHER") && hasValue(values.intermediary_platform_other)) {
    orderFormExtra.intermediary_platform_other = values.intermediary_platform_other;
  } else {
    delete orderFormExtra.intermediary_platform_other;
  }
  return { accountExtraValues, orderFormExtra };
}

/** 读取参与方表单同步的客户来源。 */
export function resolveCustomerSource(values: Values, isDg: boolean): string | undefined {
  return values[isDg ? "dg_customer_source" : "customer_source"] as string | undefined;
}

/** 订单备注：HS/DG 汇总客户来源，TH 汇总供货方备注，其余取原备注。 */
export function buildOrderNote(
  values: Values,
  kind: { isRecovery: boolean; isTh: boolean; isDg: boolean },
): string | undefined {
  if (kind.isTh) return undefined;
  return values[kind.isDg ? "dg_note" : "note"] as string;
}

/** 建单客户草稿：由订单接口在同一事务内复用已有客户或新建档案。 */
export function buildCustomerInput(args: {
  values: Values;
  isRecovery: boolean;
  isDg: boolean;
}) {
  const { values, isRecovery, isDg } = args;
  if (!(isRecovery || isDg)) return undefined;
  return buildCustomerDraft(values, isDg ? "CONSIGNOR" : "SELLER", isDg);
}

/** 建单供货方草稿：由订单接口在同一事务内复用已有合作方或新建档案。 */
export function buildCounterpartyInput(args: {
  values: Values;
  isTh: boolean;
}) {
  const { values, isTh } = args;
  if (!isTh) return undefined;
  const draft = values.counterparty_input as { display_name?: string; type?: string; source?: string; extra_values?: Record<string, unknown> } | undefined;
  if (values.counterparty_mode === "new" && draft?.display_name?.trim()) {
    return { ...draft, display_name: draft.display_name.trim(), type: draft.type ?? "PEER", role: "PEER",
      contact_name: values.supplier_contact_name as string | undefined, phone: values.supplier_phone as string | undefined,
      wechat: values.supplier_wechat as string | undefined, qq: values.supplier_qq as string | undefined,
      note: values.supplier_note as string | undefined };
  }
  if (typeof values.counterparty_id === "number" && typeof values.counterparty_selected_name === "string") {
    return { display_name: values.counterparty_selected_name, type: "PEER", role: "PEER",
      resolution: { action: "USE" as const, record_id: values.counterparty_id } };
  }
  return undefined;
}

/** 建单时的随单成本（自定义支出项），仅 HS/TH 有。 */
function buildInitialCosts(values: Values, isRecovery: boolean, isTh: boolean, businessDate: string) {
  if (!isRecovery && !isTh) return [];
  return [
    ...((values.expense_items as Array<{ amount?: unknown; note?: unknown }> | undefined) ?? [])
      .filter((item) => Number(item.amount) > 0)
      .map((item) => ({
        amount: String(item.amount), occurred_on: businessDate,
        pool_id: values.payment_pool_id as number, flow_category: "OTHER",
        note: String(item.note ?? "") || undefined,
      })),
  ];
}

/** 账号资料统一走 account_snapshot（后端据此内联建库存账号并发放 KU_ 编号）。 */
function buildAccountSnapshot(values: Values, accountExtraValues: Record<string, unknown>) {
  return {
    game_account: values.game_account as string,
    game_type: values.game_type as string | undefined,
    game_password: values.game_password as string | undefined,
    channel_region: values.channel_region as string | undefined,
    bound_phone: values.bound_phone as string | undefined,
    bound_phone_owner: values.bound_phone_owner as string | undefined,
    has_secondary: values.has_secondary === "Y" ? true : values.has_secondary === "N" ? false : undefined,
    // 二次图片只在「有二次」时随号入库；无二次时表单残留不提交。
    secondary_images: values.has_secondary === "Y"
      ? ((values.secondary_images as string[] | undefined)?.length ? values.secondary_images as string[] : undefined)
      : undefined,
    wallet_realname: values.wallet_realname as string | undefined,
    // 钱包实名注销佐证图：仅「已注销」时随号入库。
    wallet_realname_images: values.wallet_realname === "Y"
      ? ((values.wallet_realname_images as string[] | undefined)?.length ? values.wallet_realname_images as string[] : undefined)
      : undefined,
    camp_account: values.camp_account as string | undefined,
    note: values.game_account_note as string | undefined,
    extra_values: Object.keys(accountExtraValues).length ? accountExtraValues : undefined,
  };
}

/** 建单时的首笔买入流水，仅 HS/TH 有。 */
function buildInitialBuy(values: Values, isRecovery: boolean, isTh: boolean, businessDate: string) {
  if (!isRecovery && !isTh) return undefined;
  return {
    amount: String((isRecovery ? values.recovery_price : values.th_purchase_amount) ?? 0),
    occurred_on: businessDate, portion: "PRINCIPAL", pool_id: values.payment_pool_id as number,
  };
}
