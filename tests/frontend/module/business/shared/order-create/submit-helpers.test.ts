// @vitest-environment jsdom
// 选项字典在加载时会注册浏览器 storage 事件监听器。
import { describe, expect, it } from "vitest";
import { buildCounterpartyInput, buildCreateOrderPayload, buildCustomerInput, buildOrderNote, resolveCustomerSource, splitFormExtra } from "@/business/shared/order-create/create/submit-helpers";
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
});

describe("splitFormExtra", () => {
  it("不把清空的可选字段以 null 送入订单扩展字段", () => {
    const result = splitFormExtra({ form_extra: { optional_number: null } }, config);
    expect(result.orderFormExtra).toEqual({});
  });
});

it("只有空白的选填昵称不生成参与方草稿", () => {
  expect(buildCustomerInput({ values: { customer_nickname: "   " }, isRecovery: true, isDg: false, resolvedCustomerSource: undefined })).toBeUndefined();
  expect(buildCustomerInput({ values: { dg_customer_nickname: "   " }, isRecovery: false, isDg: true, resolvedCustomerSource: undefined })).toBeUndefined();
  expect(buildCounterpartyInput({ values: { supplier_nickname: "   " }, isTh: true })).toBeUndefined();
});

it("代挂没有客户来源时仍保存订单备注", () => {
  expect(buildOrderNote({ dg_note: "委托备注" }, { isRecovery: false, isTh: false, isDg: true }, undefined)).toBe("委托备注");
});

it.each([
  [{ customer_source: "其他" }, false],
  [{ dg_customer_source: "其他", dg_customer_source_other: "  " }, true],
])("选择其他来源但未填写说明时保留其他选项", (values, isDg) => {
  expect(resolveCustomerSource(values, isDg)).toBe("其他");
});
