import { Form } from "antd";
import type { FormInstance } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { installmentsApi, type SaleInstallmentPlan } from "../../../shared/api/installments.api";
import { normalizeError } from "../../../shared/api/client";
import { validInstallmentPeriods } from "../../../shared/api/types/installments";
import { compareMoney, sumMoney } from "../../../shared/lib/money";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { resizeInstallmentSchedule } from "../forms/InstallmentScheduleFields";

export function useSaleInstallmentPlan(form: FormInstance, accountKey: string) {
  const session = useRequestSession(accountKey);
  const paymentMethod = Form.useWatch("payment_method", form) ?? "FULL";
  const saleAmount = Form.useWatch("amount", form);
  const downPayment = Form.useWatch("down_payment", form);
  const serviceFee = Form.useWatch("service_fee", form);
  const perPeriod = Form.useWatch("per_period", form);
  const periods = Form.useWatch("periods", form);
  const manual = useRef({ amount: false, fee: false });
  const cache = useRef<{ key: string; promise: Promise<SaleInstallmentPlan> }>();
  const [plan, setPlan] = useState<SaleInstallmentPlan | null>(null);
  const [planError, setPlanError] = useState<ReturnType<typeof normalizeError> | null>(null);

  // AntD 的程序回填不会触发 onValuesChange。
  function markPlanEdits(changed: Record<string, unknown>) {
    if ("per_period" in changed) manual.current.amount = Boolean(String(changed.per_period ?? ""));
    if ("per_period_service_fee" in changed) manual.current.fee = Boolean(String(changed.per_period_service_fee ?? ""));
  }
  const manualAmount = manual.current.amount ? perPeriod : undefined;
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
    const payload = planInput(saleAmount, downPayment, serviceFee, periods, manualAmount);
    if (paymentMethod !== "INSTALLMENT" || !validInstallmentPeriods(payload.periods)
      || ![payload.sale_amount, payload.down_payment, payload.service_fee, payload.per_period ?? "0"]
        .every(value => (compareMoney(value, "0") ?? -1) >= 0)
      || compareMoney(payload.down_payment, payload.sale_amount) === 1
      || sumMoney([payload.sale_amount, payload.service_fee]) === "0.00") return;
    let cancelled = false;
    const token = session.current();
    const timer = window.setTimeout(() => {
      void preview(payload).then((result) => {
        if (cancelled || !session.isCurrent(token)) return;
        setPlan(result);
        if (!manual.current.fee) form.setFieldValue("per_period_service_fee", result.per_period_service_fee);
        if (!manual.current.amount) form.setFieldValue("per_period", result.per_period);
      }).catch((cause) => {
        if (!cancelled && session.isCurrent(token)) setPlanError(normalizeError(cause));
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [preview, downPayment, form, manualAmount, periods, saleAmount, serviceFee, session, paymentMethod]);

  useEffect(() => {
    if (paymentMethod !== "INSTALLMENT") return;
    const count = Number(periods);
    if (!validInstallmentPeriods(count)) return;
    const current = form.getFieldValue("installment_schedule") as Array<{ due_on?: unknown }> | undefined;
    const next = resizeInstallmentSchedule(current, count, (index) => ({ due_on: dayjs().add(index + 1, "month") })).map((item, index) => ({
      ...item,
      due_on: item.due_on ?? dayjs().add(index + 1, "month"),
    }));
    if (current?.length !== next.length || current.some((item) => !item?.due_on)) form.setFieldValue("installment_schedule", next);
  }, [form, paymentMethod, periods]);

  const resetPlan = useCallback(() => {
    manual.current = { amount: false, fee: false };
    cache.current = undefined;
    setPlan(null);
    setPlanError(null);
  }, []);
  async function resolvePlan(values: Record<string, unknown>) {
    const { amount, fee } = manual.current;
    if (amount && fee) return {};
    const result = await preview(planInput(values.amount, values.down_payment, values.service_fee,
      values.periods, amount ? values.per_period : undefined));
    if (result.per_period_matches === false) throw new Error("每期金额与分期总额不匹配");
    return {
      per_period: amount ? values.per_period : result.per_period,
      per_period_service_fee: fee ? values.per_period_service_fee : result.per_period_service_fee,
    };
  }
  return { paymentMethod, saleAmount, downPayment, perPeriod, plan, resetPlan, markPlanEdits, resolvePlan, planError };
}

function planInput(sale: unknown, down: unknown, fee: unknown, count: unknown, manualAmount: unknown) {
  return {
    sale_amount: String(sale ?? ""),
    down_payment: String(down || "0"),
    service_fee: String(fee || "0"),
    periods: Number(count),
    ...(manualAmount == null ? {} : { per_period: String(manualAmount) }),
  };
}
