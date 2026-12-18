import { Form } from "antd";
import type { FormInstance } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { installmentsApi, type SaleInstallmentPlan } from "../../../shared/api/installments.api";
import { compareMoney } from "../../../shared/lib/money";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { resizeInstallmentSchedule } from "../forms/InstallmentScheduleFields";

export function useSaleInstallmentPlan(form: FormInstance, accountKey: string, refreshSuggestedAmount: boolean) {
  const session = useRequestSession(accountKey);
  const paymentMethod = Form.useWatch("payment_method", form) ?? "FULL";
  const saleAmount = Form.useWatch("amount", form);
  const downPayment = Form.useWatch("down_payment", form);
  const serviceFee = Form.useWatch("service_fee", form);
  const periodServiceFee = Form.useWatch("per_period_service_fee", form);
  const perPeriod = Form.useWatch("per_period", form);
  const periods = Form.useWatch("periods", form);
  const lastAutoPeriodFee = useRef<string | undefined>();
  const lastAutoPeriodAmount = useRef<string | undefined>();
  const [plan, setPlan] = useState<SaleInstallmentPlan | null>(null);

  useEffect(() => {
    setPlan(null);
    const count = Number(periods);
    const sale = String(saleAmount ?? "");
    const down = String(downPayment || "0");
    const saleValid = compareMoney(sale, "0");
    const downValid = compareMoney(down, sale);
    const fee = Number(serviceFee ?? 0);
    if (!Number.isInteger(count) || count <= 0 || saleValid === null
      || downValid === null || downValid > 0 || !Number.isFinite(fee) || fee < 0) {
      return;
    }
    let cancelled = false;
    const token = session.current();
    const timer = window.setTimeout(() => {
      // 自动回填的旧金额不能作为手填约束，否则改期数后末期可能为零或负数。
      const isAutoAmount = perPeriod === undefined || (lastAutoPeriodAmount.current !== undefined && compareMoney(String(perPeriod), lastAutoPeriodAmount.current) === 0);
      void installmentsApi.previewSalePlan({
        sale_amount: String(saleAmount),
        down_payment: String(downPayment ?? 0),
        service_fee: String(serviceFee ?? 0),
        periods: count,
        ...(perPeriod == null || perPeriod === "" || (refreshSuggestedAmount && isAutoAmount) ? {} : { per_period: String(perPeriod) }),
      }).then((result) => {
        if (cancelled || !session.isCurrent(token)) return;
        setPlan(result);
        const nextFee = result.per_period_service_fee;
        const isAutoFee = periodServiceFee === undefined || (lastAutoPeriodFee.current !== undefined && compareMoney(String(periodServiceFee), lastAutoPeriodFee.current) === 0);
        if (isAutoFee) {
          form.setFieldValue("per_period_service_fee", nextFee);
          lastAutoPeriodFee.current = nextFee;
        }
        const nextAmount = result.per_period;
        if (isAutoAmount) {
          form.setFieldValue("per_period", nextAmount);
          lastAutoPeriodAmount.current = nextAmount;
        }
      }).catch(() => {
        if (!cancelled && session.isCurrent(token)) setPlan(null);
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accountKey, downPayment, form, periodServiceFee, perPeriod, periods, refreshSuggestedAmount, saleAmount, serviceFee, session]);

  useEffect(() => {
    if (paymentMethod !== "INSTALLMENT") return;
    const count = Number(periods);
    if (!Number.isInteger(count) || count <= 0) return;
    const current = form.getFieldValue("installment_schedule") as Array<{ due_on?: unknown }> | undefined;
    const next = resizeInstallmentSchedule(current, count, (index) => ({ due_on: dayjs().add(index + 1, "month") })).map((item, index) => ({
      ...item,
      due_on: item.due_on ?? dayjs().add(index + 1, "month"),
    }));
    if (current?.length !== next.length || current.some((item) => !item?.due_on)) form.setFieldValue("installment_schedule", next);
  }, [form, paymentMethod, periods]);

  const resetPlan = useCallback(() => {
    lastAutoPeriodFee.current = undefined;
    lastAutoPeriodAmount.current = undefined;
    setPlan(null);
  }, []);
  const resolvePeriodServiceFee = async (values: Record<string, unknown>) => {
    const current = values.per_period_service_fee;
    const manuallyEntered = current !== undefined && current !== null && current !== ""
      && (lastAutoPeriodFee.current === undefined || compareMoney(String(current), lastAutoPeriodFee.current) !== 0);
    if (manuallyEntered) return String(current);
    const preview = await installmentsApi.previewSalePlan({
      sale_amount: String(values.amount),
      down_payment: String(values.down_payment ?? 0),
      service_fee: String(values.service_fee ?? 0),
      periods: Number(values.periods),
      per_period: String(values.per_period),
    });
    return preview.per_period_service_fee;
  };
  return { paymentMethod, saleAmount, downPayment, perPeriod, plan, resetPlan, resolvePeriodServiceFee };
}
