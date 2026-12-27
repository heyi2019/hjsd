/** 配置驱动的标签 / 必填 / 条件校验规则；拆分自 ConfigurableField.tsx。 */
import { Form } from "antd";
import type { FormInstance } from "antd";
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useReducer, useRef } from "react";
import type { Rule } from "antd/es/form";
import type { RequiredWhen } from "../../api/types/forms";
import { fieldConfigFor } from "./context";
import type { FieldConfigMap } from "./context";
import { requiredTextRules } from "../../lib/validators";

export function isFieldActive(config: FieldConfigMap, key: string): boolean {
  const def = fieldConfigFor(config, key);
  return def ? def.is_active : true;
}

export function fieldLabel(config: FieldConfigMap, key: string, fallback: string): string {
  return fieldConfigFor(config, key)?.label ?? fallback;
}

/** 判断条件必填是否命中：values 为当前表单值（至少含依赖字段）。
 *  - filled：依赖字段有值（数组非空 / 非空字符串 / 非 null）→ 命中；
 *  - eq：依赖字段值属于触发值 → 命中；
 *  - ne：依赖字段值不属于触发值 → 命中。
 *  依赖值可能来自多选（数组），按任一值命中处理。
 */
export function isConditionActive(
  cond: RequiredWhen | null | undefined,
  values?: Record<string, unknown>,
): boolean {
  if (!cond) return false;
  if (cond.second) {
    const first = isConditionActive({ ...cond, second: undefined }, values);
    return cond.join === "any" ? first || isConditionActive(cond.second, values) : first && isConditionActive(cond.second, values);
  }
  const raw = values?.[cond.field];
  if (cond.op === "filled") {
    if (Array.isArray(raw)) return raw.length > 0;
    return raw !== undefined && raw !== null && String(raw).trim() !== "";
  }
  const triggers = cond.values ?? [];
  const current = (Array.isArray(raw) ? raw : [raw]).map((item) => String(item ?? ""));
  const hit = current.some((item) => triggers.includes(item));
  return cond.op === "ne" ? !hit : hit;
}

/** 合并必填（配置为最终口径）：
 *  - 配置条件必填（required_when 非空）→ 条件命中时必填，否则选填（剥离基础规则中的必填项）；
 *  - 配置 required=true → 强制必填（保留基础与条件校验规则，基础无必填时追加）；
 *  - 配置 required=false 且无条件 → 剥离基础规则中的必填项（保留金额格式等校验器），即纯选填；
 *  - 无配置 → 原 rules（降级保持既有行为）。
 */
export function resolveRules(
  config: FieldConfigMap,
  key: string,
  baseRules?: Rule[],
  values?: Record<string, unknown>,
): Rule[] {
  const def = fieldConfigFor(config, key);
  const base = (baseRules ?? []).filter(Boolean) as Rule[];
  if (!def) return base;
  if ((key === "business_proof_images" || key === "proof_images") && !def.is_custom) {
    const payment = key === "proof_images" && ["REFUND", "STUDIOEXP"].includes(def.order_type_code);
    const message = def.label + "必填";
    return def.required || (def.required_when && isConditionActive(def.required_when, values))
      ? [...base, { type: "array", required: true, min: 1,
          message: payment ? createElement("span", { hidden: true }, message) : message }]
      : base;
  }
  // 金额类字段（NUMBER/MONEY）在「必填」语义下不允许为 0 / 负数；排序允许 0。
  // 选填（含条件必填未命中）时本规则不挂载，留空传 0 由后端按选填口径放行。
  const isMoney = def.field_type === "MONEY" || (def.field_type === "NUMBER" && def.field_key !== "sort_order");
  const moneyPositiveRule: Rule = {
    validator(_rule, value) {
      if (value === undefined || value === null || value === "") return Promise.resolve();
      const n = typeof value === "number" ? value : Number(value);
      if (Number.isNaN(n)) return Promise.resolve();
      return n > 0 ? Promise.resolve() : Promise.reject(new Error(`${def.label}必须大于 0`));
    },
  };
  const zeroAllowed = (def.order_type_code === "FUNDRECON" && def.field_key === "statement_balance") ||
    (["INSTCANCEL", "INVCANCEL"].includes(def.order_type_code) && def.field_key === "refund_amount");
  const requiresPositive = isMoney && !(zeroAllowed && !def.is_custom);
  if (def.required) {
    const hasRequired = base.some((rule) => rule && (rule as { required?: boolean }).required);
    const rules = hasRequired ? [...base] : [...base, { required: true, message: `${def.label}必填` } as Rule];
    if (requiresPositive) rules.push(moneyPositiveRule);
    return def.field_type === "TEXT" ? requiredTextRules(rules) : rules;
  }
  const stripped = base.filter((rule) => !(rule as { required?: boolean }).required);
  if (def.required_when) {
    if (isConditionActive(def.required_when, values)) {
      const rules = [...stripped, { required: true, message: `${def.label}必填` } as Rule];
      if (requiresPositive) rules.push(moneyPositiveRule);
      return def.field_type === "TEXT" ? requiredTextRules(rules) : rules;
    }
    return stripped;
  }
  return stripped;
}

export type NestedFormRecord = { field: string; extras: string };

type ConditionSource = { field?: string; second?: string; recordKey?: string; extraKey: string };

/** 表单业务条件可使用已解析的值，保留控件原值用于提交。 */
export const ConditionValuesContext = createContext<Record<string, unknown> | undefined>(undefined);

/** 直接读依赖字段，包含尚未挂载但保留在表单中的值。 */
function readConditionFields(form: FormInstance, { field, second, recordKey, extraKey }: ConditionSource, overrides?: Record<string, unknown>) {
  if (!field) return undefined;
  const prefix = recordKey ? [recordKey] : [];
  const read = (key: string) => {
    if (!recordKey && overrides && Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key];
    const direct = form.getFieldValue([...prefix, key]);
    return direct === undefined ? form.getFieldValue([...prefix, extraKey, key]) : direct;
  };
  return second ? { [field]: read(field), [second]: read(second) } : { [field]: read(field) };
}

function readCondition(values: Record<string, unknown>, source: ConditionSource) {
  const { field, second, recordKey, extraKey } = source;
  if (!field) return undefined;
  const record = (recordKey ? values?.[recordKey] : values) as Record<string, unknown> | undefined;
  const extra = record?.[extraKey] as Record<string, unknown> | undefined;
  const read = (key: string) => {
    const direct = record?.[key];
    return direct === undefined ? extra?.[key] : direct;
  };
  return second ? { [field]: read(field), [second]: read(second) } : { [field]: read(field) };
}

/** 监听器独立挂载，切换必填条件不卸载输入控件或清除 preserve=false 的值。 */
function ConditionWatcher({ condition, nested, active, refresh }: {
  condition: RequiredWhen; nested?: NestedFormRecord; active: boolean; refresh: () => void;
}) {
  const values = useConditionDependencies(condition.field, condition.second?.field, nested);
  const next = isConditionActive(condition, values);
  useLayoutEffect(() => {
    if (next !== active) refresh();
  }, [next, active, refresh]);
  return null;
}

export function useFieldCondition(condition?: RequiredWhen | null, nested?: NestedFormRecord) {
  const form = Form.useFormInstance();
  const overrides = useContext(ConditionValuesContext);
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  if (!condition?.field || !form) return {};
  const values = readConditionFields(form, {
    field: condition.field, second: condition.second?.field, recordKey: nested?.field, extraKey: nested?.extras ?? "form_extra",
  }, overrides);
  const active = isConditionActive(condition, values);
  return { values, active, watcher: createElement(ConditionWatcher, { condition, nested, active, refresh }) };
}

/** 同一条记录的组合条件共用一次订阅。切换依赖时同步使用最新字段名和嵌套路径。 */
function useConditionDependencies(field?: string, second?: string, nested?: NestedFormRecord) {
  const form = Form.useFormInstance();
  const overrides = useContext(ConditionValuesContext);
  const source = { field, second, recordKey: nested?.field, extraKey: nested?.extras ?? "form_extra" };
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const selectValue = useCallback((values: Record<string, unknown>): Record<string, unknown> | undefined => {
    return readCondition(values, sourceRef.current);
  }, []);
  Form.useWatch(selectValue, form);
  return field && form ? readConditionFields(form, source, overrides) : undefined;
}

export function useConditionFieldValue(field: string | undefined, nested?: NestedFormRecord): unknown {
  const values = useConditionDependencies(field, undefined, nested);
  return field ? values?.[field] : undefined;
}

/** 订阅条件依赖字段的当前值；无条件时返回 undefined。 */
export function useConditionValues(cfg: FieldConfigMap, key: string): Record<string, unknown> | undefined {
  const condField = fieldConfigFor(cfg, key)?.required_when?.field;
  const depValue = useConditionFieldValue(condField);
  return condField ? { [condField]: depValue } : undefined;
}
