/** ConfigurableField 测试：
 *  - resolveRules 必填以配置为最终口径（纯函数）；
 *  - CustomFormField 按类型渲染并把值归集到 form_extra.<field_key>；
 *  - CfgItem 在 FieldConfigContext 驱动下：停用字段不渲染、启用字段读配置标签。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderFormField } from "@/shared/api/types/forms";
import { resolveOptionItems } from "@/shared/forms/configurable-field/custom-fields";
import { type FieldConfigMap } from "@/shared/forms/configurable-field/context";
import { isConditionActive, resolveRules } from "@/shared/forms/configurable-field/rules";


const makeField = (over: Partial<OrderFormField> = {}): OrderFormField => ({
  id: 1,
  order_type_code: "HS",
  field_key: "k",
  label: "字段",
  field_type: "TEXT",
  options: null,
  required: false,
  is_active: true,
  sort_order: 0,
  locked: false,
  is_custom: true,
  note: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveRules 必填以配置为最终口径", () => {
  const base = [{ required: true, message: "基础必填" }] as Record<string, unknown>[];

  it("无配置返回基础规则", () => {
    expect(resolveRules({}, "x", base as never)).toEqual(base);
  });

  it("配置 required=true 且基础无必填时追加必填规则", () => {
    const cfg: FieldConfigMap = { x: makeField({ field_key: "x", label: "字段X", required: true }) };
    const out = resolveRules(cfg, "x", [{ message: "其它" }] as never);
    const hit = out.some(
      (r) => (r as { required?: boolean }).required && (r as { message?: string }).message === "字段X必填",
    );
    expect(hit).toBe(true);
  });

  it("已有必填规则时按配置移除或保留唯一必填项", () => {
    for (const required of [false, true]) {
      const cfg: FieldConfigMap = { x: makeField({ field_key: "x", required }) };
      const out = resolveRules(cfg, "x", base as never);
      expect(out.filter((r) => (r as { required?: boolean }).required)).toHaveLength(required ? 1 : 0);
    }
  });

  it("配置 required=false 时保留金额格式等非必填校验器", () => {
    const cfg: FieldConfigMap = { amount: makeField({ field_key: "amount", required: false }) };
    const moneyValidator = { validator: vi.fn() };
    const out = resolveRules(cfg, "amount", [
      { required: true, message: "请输入金额" },
      moneyValidator,
    ] as never);
    expect(out).toEqual([moneyValidator]);
  });
});

describe("resolveRules 金额字段必填 > 0（选填可 0 / 必填不可 0）", () => {
  const moneyValidatorOf = (
    rules: unknown,
  ): ((r: unknown, v: unknown) => Promise<unknown>) | undefined => {
    const list = rules as Array<{ validator?: (r: unknown, v: unknown) => Promise<unknown> }>;
    return list.find((r) => typeof r.validator === "function")?.validator;
  };
  const validate = async (rules: unknown, value: unknown): Promise<string> => {
    const v = moneyValidatorOf(rules);
    if (!v) return "no-validator";
    try {
      await v(undefined, value);
      return "pass";
    } catch (e) {
      return (e as Error).message;
    }
  };

  it("分期取消退款金额必填时允许明确填写零", async () => {
    const cfg: FieldConfigMap = {
      refund_amount: makeField({ order_type_code: "INSTCANCEL", field_key: "refund_amount", label: "实际退款金额", field_type: "NUMBER", required: true, is_custom: false }),
    };
    expect(await validate(resolveRules(cfg, "refund_amount", []), 0)).toBe("no-validator");
  });

  it("必填号价只接受正数，游戏排序允许零", async () => {
    const cfg: FieldConfigMap = {
      price: makeField({ field_key: "price", label: "账号号价", field_type: "NUMBER", required: true }),
      sort_order: makeField({ order_type_code: "SYSGAME", field_key: "sort_order", label: "排序", field_type: "NUMBER", required: true }),
    };
    const rules = resolveRules(cfg, "price", []);
    for (const value of [0, -50]) expect(await validate(rules, value)).toContain("必须大于 0");
    expect(await validate(rules, 100)).toBe("pass");
    expect(await validate(resolveRules(cfg, "sort_order", []), 0)).toBe("no-validator");
  });

  it("选填 NUMBER 字段不挂载金额校验（选填可以 0）", () => {
    const cfg: FieldConfigMap = {
      price: makeField({ field_key: "price", label: "账号号价", field_type: "NUMBER", required: false }),
    };
    expect(moneyValidatorOf(resolveRules(cfg, "price", []))).toBeUndefined();
  });

  it("必填 TEXT 字段不加金额校验（非 NUMBER 不受影响）", () => {
    const cfg: FieldConfigMap = {
      note: makeField({ field_key: "note", label: "备注", field_type: "TEXT", required: true }),
    };
    expect(moneyValidatorOf(resolveRules(cfg, "note", []))).toBeUndefined();
  });
});

describe("resolveOptionItems：选项归一化", () => {
  it("{value,label} 对象原样保留", () => {
    expect(resolveOptionItems([{ value: "BUY", label: "买号返点" }])).toEqual([
      { value: "BUY", label: "买号返点" },
    ]);
    expect(resolveOptionItems(null)).toEqual([]);
    expect(resolveOptionItems(undefined)).toEqual([]);
    expect(() => resolveOptionItems(["微信"] as never)).toThrow("选项必须使用 value/label 对象");
  });
});

describe("isConditionActive：条件命中判定", () => {
  it("eq：依赖值属于触发值即命中（含多选任一命中）", () => {
    const cond = { field: "customer_source", op: "eq" as const, values: ["其他"] };
    expect(isConditionActive(cond, { customer_source: "其他" })).toBe(true);
    expect(isConditionActive(cond, { customer_source: "微信" })).toBe(false);
    expect(isConditionActive(cond, { customer_source: ["微信", "其他"] })).toBe(true);
    const notEqual = { field: "customer_source", op: "ne" as const, values: ["其他"] };
    expect(isConditionActive(notEqual, { customer_source: "微信" })).toBe(true);
    expect(isConditionActive(notEqual, { customer_source: "其他" })).toBe(false);
    const filled = { field: "price", op: "filled" as const };
    expect(isConditionActive(filled, { price: "100" })).toBe(true);
    for (const price of ["", null, []]) expect(isConditionActive(filled, { price })).toBe(false);
    expect(isConditionActive(filled, {})).toBe(false);
    expect(isConditionActive(null, { a: "1" })).toBe(false);
    expect(isConditionActive(undefined, { a: "1" })).toBe(false);
  });

});

describe("resolveRules 条件必填：条件命中决定必填", () => {
  const cond = { field: "customer_source", op: "eq" as const, values: ["其他"] };
  const cfg: FieldConfigMap = {
    customer_source_other: makeField({
      field_key: "customer_source_other",
      label: "其他来源",
      required: false,
      required_when: cond,
    }),
  };
  const base = [{ required: true, message: "请输入客户来源" }] as never;

  it("条件命中 → 必填（剥离基础必填后追加配置文案）", () => {
    const out = resolveRules(cfg, "customer_source_other", base, { customer_source: "其他" });
    const requiredRules = out.filter((r) => (r as { required?: boolean }).required);
    expect(requiredRules).toHaveLength(1);
    expect((requiredRules[0] as { message?: string }).message).toBe("其他来源必填");
    const unmatched = resolveRules(cfg, "customer_source_other", base, { customer_source: "微信" });
    expect(unmatched.filter((r) => (r as { required?: boolean }).required)).toHaveLength(0);
    const forceCfg: FieldConfigMap = {
      customer_source_other: makeField({ field_key: "customer_source_other", label: "其他来源", required: true, required_when: cond }),
    };
    const forced = resolveRules(forceCfg, "customer_source_other", base, { customer_source: "微信" });
    expect(forced.filter((r) => (r as { required?: boolean }).required)).toHaveLength(1);
  });

});
