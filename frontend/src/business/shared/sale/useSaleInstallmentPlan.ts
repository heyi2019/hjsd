import { Form } from "antd";
import type { FormInstance } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { installmentsApi, type SaleInstallmentPlan } from "../../../shared/api/installments.api";
import { normalizeError } from "../../../shared/api/client";
import { validInstallmentPeriods } from "../../../shared/api/types/installments";
import { compareMoney, isMoneyString, sumMoney } from "../../../shared/lib/money";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { repaymentPeriods, resizeInstallmentSchedule } from "./installmentSchedule";

type PlanField = "per_period" | "per_period_service_fee";

export function useSaleInstallmentPlan(form: FormInstance, accountKey: string) {
  const session = useRequestSession(accountKey);
  const paymentMethod = Form.useWatch("payment_method", form) ?? "FULL";
  const saleAmount = Form.useWatch("amount", form);
  const downPayment = Form.useWatch("down_payment", form);
  const serviceFee = Form.useWatch("service_fee", form);
  const perPeriod = Form.useWatch("per_period", form);
  const periods = Form.useWatch("periods", form);
  const [manualAmount, setManualAmount] = useState<string>();
  const focused = useRef<PlanField | null>(null);
  const manualFee = useRef(false);
  const cache = useRef<{ key: string; promise: Promise<SaleInstallmentPlan> }>();
  const [plan, setPlan] = useState<SaleInstallmentPlan | null>(null);
  const [planError, setPlanError] = useState<ReturnType<typeof normalizeError> | null>(null);

  // AntD 的程序回填不会触发 onValuesChange。
  function markPlanEdits(changed: Record<string, unknown>) {
    // 清空后输入新金额的间隙不能用自动金额抢占输入框；失焦时才恢复自动试算。
    if ("per_period" in changed) setManualAmount(String(changed.per_period ?? ""));
    if ("per_period_service_fee" in changed) manualFee.current = true;
  }
  // 试算可能在聚焦和首次输入之间返回，编辑期间不改变光标下的值。
  function beginPlanEdit(field: PlanField) {
    focused.current = field;
  }
  function finishPlanEdit(field: PlanField) {
    if (focused.current === field) focused.current = null;
    if (String(form.getFieldValue(field) ?? "").trim()) return;
    if (field === "per_period") {
      if (manualAmount === undefined && plan) form.setFieldValue(field, plan.per_period);
      setManualAmount(undefined);
    } else {
      manualFee.current = false;
      if (plan) form.setFieldValue(field, plan.per_period_service_fee);
    }
  }

  const preview = useCallback((payload: Parameters<typeof installmentsApi.previewSalePlan>[0]) => {
    const key = JSON.stringify([accountKey, payload.periods, sumMoney([payload.sale_amount]),
      sumMoney([payload.down_payment]), sumMoney([payload.service_fee]),
      payload.per_period == null ? null : sumMoney([payload.per_period])]);
    if (cache.current?.key === key) return cache.current.promise;
    const promise = installmentsApi.previewSalePlan(payload).catch((cause) => {
      if (cache.current?.promise === promise) cache.current = undefined;
      throw cause;
    });
    cache.current = { key, promise };
    return promise;
  }, [accountKey]);

  useEffect(() => {
    setPlan(null);
    setPlanError(null);
    if (paymentMethod !== "INSTALLMENT") return;
    // 旧计划失效后移除自动回填的数值，保留手填项。
    if (manualAmount === undefined && form.getFieldValue("per_period")) form.setFieldValue("per_period", "");
    if (!manualFee.current && form.getFieldValue("per_period_service_fee")) form.setFieldValue("per_period_service_fee", "");
    const payload = planInput(saleAmount, downPayment, serviceFee, periods, manualAmount);
    if (!validInstallmentPeriods(Number(periods)) || !validInstallmentPeriods(payload.periods)
      || ![payload.sale_amount, payload.down_payment, payload.service_fee, payload.per_period ?? "0"]
        .every(value => isMoneyString(value) && !value.startsWith("-"))
      || compareMoney(payload.down_payment, payload.sale_amount) === 1
      || sumMoney([payload.sale_amount, payload.service_fee]) === "0.00") return;
    let cancelled = false;
    const token = session.current();
    void preview(payload).then((result) => {
      if (cancelled || !session.isCurrent(token)) return;
      setPlan(result);
      if (!manualFee.current && focused.current !== "per_period_service_fee") form.setFieldValue("per_period_service_fee", result.per_period_service_fee);
      if (manualAmount === undefined && focused.current !== "per_period") form.setFieldValue("per_period", result.per_period);
    }).catch((cause) => {
      if (!cancelled && session.isCurrent(token)) setPlanError(normalizeError(cause));
    });
    return () => { cancelled = true; };
  }, [preview, downPayment, form, manualAmount, periods, saleAmount, serviceFee, session, paymentMethod]);

  useEffect(() => {
    if (paymentMethod !== "INSTALLMENT") return;
    const count = repaymentPeriods(periods, downPayment);
    if (!validInstallmentPeriods(Number(periods))) return;
    if (count === 0) {
      form.setFieldValue("installment_schedule", []);
      return;
    }
    if (!validInstallmentPeriods(count)) return;
    const current = form.getFieldValue("installment_schedule") as Array<{ due_on?: unknown }> | undefined;
    if (current?.length === count && current.every(item => item?.due_on)) return;
    const base = dayjs();
    const next = resizeInstallmentSchedule(current, count).map((item, index) =>
      item?.due_on ? item : { ...item, due_on: base.add(index + 1, "month") });
    form.setFieldValue("installment_schedule", next);
  }, [form, paymentMethod, periods, downPayment]);

  async function resolvePlan(values: Record<string, unknown>) {
    const amount = manualAmount !== undefined;
    const fee = manualFee.current && values.per_period_service_fee !== "";
    // 手填两项也要复用并等待当前草稿的试算，校验通过后才能登记售出。
    const result = await preview(planInput(values.amount, values.down_payment, values.service_fee,
      values.periods, amount ? values.per_period : undefined));
    if (result.per_period_matches === false) throw new Error("每期金额与分期总额不匹配");
    return {
      per_period: amount ? values.per_period : result.per_period,
      per_period_service_fee: fee ? values.per_period_service_fee : result.per_period_service_fee,
    };
  }
  return { paymentMethod, saleAmount, downPayment, perPeriod, plan, markPlanEdits, beginPlanEdit, finishPlanEdit, resolvePlan, planError };
}

function planInput(sale: unknown, down: unknown, fee: unknown, count: unknown, manualAmount: unknown) {
  return {
    sale_amount: String(sale ?? ""),
    down_payment: String(down || "0"),
    service_fee: String(fee || "0"),
    periods: repaymentPeriods(count, down),
    ...(manualAmount == null ? {} : { per_period: String(manualAmount) }),
  };
}
