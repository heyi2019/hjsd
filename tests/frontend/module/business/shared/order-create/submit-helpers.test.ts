// @vitest-environment jsdom
// 选项字典在加载时会注册浏览器 storage 事件监听器。
import { describe, expect, it } from "vitest";
import { buildCounterpartyInput, buildCreateOrderPayload, buildCustomerInput, buildOrderNote, resolveCustomerSource, splitFormExtra, validatePartyContact } from "@/business/shared/order-create/create/submit-helpers";
import type { FieldConfigMap } from "@/shared/forms/configurable-field/context";

const config: FieldConfigMap = {
  optional_number: {
    id: 1,
    order_type_code: "HS",
    field_key: "optional_number",
    label: "可选数字",
    field_type: "NUMBER",
    options: null,
    required: false,
    is_active: true,
    sort_order: 0,
    locked: false,
    is_custom: true,
    note: null,
  },
};

it.each(["HS", "TH"] as const)("%s 建单成本只提交成本字段", (orderType) => {
  const payload = buildCreateOrderPayload({
    expense_items: [{ amount: "12.50", note: "手续费" }], payment_pool_id: 7,
  }, {}, orderType);
  expect(payload.initial_costs).toEqual([{
    amount: "12.50", occurred_on: expect.any(String), pool_id: 7,
    flow_category: "OTHER", note: "手续费",
  }]);
  expect(payload.initial_buy?.portion).toBe("PRINCIPAL");
  expect(payload.initial_buy?.note).toBeUndefined();
  const empty = buildCreateOrderPayload({ expense_items: [{ amount: "2" }], payment_pool_id: 7 }, {}, orderType);
  expect(empty.initial_costs?.[0].note).toBeFalsy();
  if (orderType === "TH") expect(buildOrderNote({ game_account_note: "账号备注", supplier_note: "供货备注" }, { isRecovery: false, isTh: true, isDg: false })).toBeUndefined();
});

describe("splitFormExtra", () => {
  it("不把清空的可选字段以 null 送入订单扩展字段", () => {
    const result = splitFormExtra({ form_extra: { optional_number: null } }, config);
    expect(result.orderFormExtra).toEqual({});
  });
});

it.each(["HS", "DG"] as const)("%s 填了联系方式时，错误定位到当前客户控件", (type) => {
  const contact = { [type === "HS" ? "customer_phone" : "dg_customer_phone"]: "13900000000" };
  expect(validatePartyContact(contact, type)?.field).toBe("customer_id");
  expect(validatePartyContact({ ...contact, customer_mode: "new", customer_input: { display_name: " " } }, type)?.field)
    .toEqual(["customer_input", "display_name"]);
  expect(validatePartyContact({ ...contact, customer_id: 3, customer_selected_name: "客户甲" }, type)).toBeUndefined();
  expect(validatePartyContact({ ...contact, customer_mode: "new", customer_input: { display_name: "客户乙" } }, type)).toBeUndefined();
  expect(validatePartyContact({}, type)).toBeUndefined();
});

it("只有空白的选填昵称不生成参与方草稿", () => {
  expect(buildCustomerInput({ values: { customer_mode: "new", customer_input: { display_name: "   " } }, isRecovery: true, isDg: false })).toBeUndefined();
  expect(buildCustomerInput({ values: { customer_mode: "new", customer_input: { display_name: "   " } }, isRecovery: false, isDg: true })).toBeUndefined();
  expect(buildCounterpartyInput({ values: { counterparty_mode: "new", counterparty_input: { display_name: "   " } }, isTh: true })).toBeUndefined();
});

it("回收关联选中的客户档案，或携带新客户的来源与扩展字段", () => {
  const selected = buildCreateOrderPayload({ customer_mode: "existing", customer_id: 23, customer_selected_name: "客户甲" }, {}, "HS");
  expect(selected.customer_input).toMatchObject({ display_name: "客户甲", role: "SELLER", resolution: { action: "USE", record_id: 23 } });
  const created = buildCreateOrderPayload({ customer_mode: "new", customer_input: { display_name: "客户乙", source: "渠道", extra_values: { region: "上海" } } }, {}, "HS");
  expect(created.customer_input).toMatchObject({ display_name: "客户乙", role: "SELLER", source: "渠道", extra_values: { region: "上海" } });
});

it("代挂建单使用共享客户资料并保留委托方角色", () => {
  const selected = buildCreateOrderPayload({ customer_mode: "existing", customer_id: 23, customer_selected_name: "客户甲" }, {}, "DG");
  expect(selected.customer_input).toMatchObject({ display_name: "客户甲", role: "CONSIGNOR", resolution: { action: "USE", record_id: 23 } });
  const created = buildCreateOrderPayload({ customer_mode: "new", customer_input: { display_name: "客户乙", source: "渠道", extra_values: { region: "上海" } }, dg_customer_phone: "13900000000" }, {}, "DG");
  expect(created.customer_input).toMatchObject({ display_name: "客户乙", role: "CONSIGNOR", source: "渠道", extra_values: { region: "上海" }, phone: "13900000000" });
});

it("提号使用选中同行，或携带新合作方的来源和扩展字段", () => {
  const selected = buildCreateOrderPayload({ counterparty_mode: "existing", counterparty_id: 25, counterparty_selected_name: "同行甲" }, {}, "TH");
  expect(selected.counterparty_input).toMatchObject({ display_name: "同行甲", type: "PEER", role: "PEER", resolution: { action: "USE", record_id: 25 } });
  const created = buildCreateOrderPayload({ counterparty_mode: "new", counterparty_input: { display_name: "同行乙", type: "PEER", source: "渠道", extra_values: { region: "上海" } } }, {}, "TH");
  expect(created.counterparty_input).toMatchObject({ display_name: "同行乙", type: "PEER", role: "PEER", source: "渠道", extra_values: { region: "上海" } });
});

it("代挂没有客户来源时仍保存订单备注", () => {
  expect(buildOrderNote({ dg_note: "委托备注" }, { isRecovery: false, isTh: false, isDg: true })).toBe("委托备注");
  const payload = buildCreateOrderPayload({ dg_customer_source: "平台" }, {}, "DG");
  expect(payload.note).toBeUndefined();
  expect(payload.form_extra?.dg_customer_source).toBe("平台");
});

it.each([
  [{ customer_source: "线下介绍" }, false],
  [{ dg_customer_source: "线下介绍" }, true],
])("从表单读取客户来源", (values, isDg) => {
  expect(resolveCustomerSource(values, isDg)).toBe("线下介绍");
});
