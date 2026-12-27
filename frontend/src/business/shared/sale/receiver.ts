/**
 * 库存售出的收款逻辑：全款收款与分期收款两段后端调用。
 * 从售出弹窗抽出，便于复用与单测。
 *
 * - 全款收款：在原入库订单上登记 SELL 事件，金额作为 PROFIT 份额入账（代挂无买入价，利润即售出金额）。
 * - 分期收款：建立库存分期出售合同（STOCK_SALE），买家分期支付。
 */
import { installmentsApi } from "../../../shared/api/installments.api";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { today } from "../../../shared/lib/format";
import { formExtraOrUndefined } from "../../../shared/lib/formExtra";
import { compareMoney, sumMoney } from "../../../shared/lib/money";
import { downPaymentPeriods, repaymentPeriods, serializeInstallmentSchedule } from "./installmentSchedule";
import type { SaleCustomerInput } from "../../../shared/api/orders-api/orders";

interface CollectPaymentInput {
  /** 关联入库订单 ID（售出事件/分期合同登记在其上）。 */
  sourceOrderId: number;
  /** 表单值。 */
  values: Record<string, unknown>;
  /** 是否代挂（CONSIGNMENT）：代挂无买入价，且只走全款。 */
  isConsignment: boolean;
  customerInput?: SaleCustomerInput;
  deliveryFormExtra?: Record<string, unknown>;
  idempotencyKey: string;
  draftDate: string;
}

type CommonPayment = Omit<CollectPaymentInput, "isConsignment">;

function paymentFields({ values, customerInput, deliveryFormExtra }: CommonPayment, received: unknown) {
  const payment = values.proof_images;
  const business = values.business_proof_images;
  return {
    pool_id: values.pool_id as number,
    operator_user_ids: values.operator_user_ids as number[] | undefined,
    customer_input: customerInput,
    delivery_form_extra: deliveryFormExtra,
    form_extra: formExtraOrUndefined(values.form_extra),
    ...(compareMoney(String(received ?? ""), "0") === 1 && Array.isArray(payment) && payment.length ? { proof_images: payment as string[] } : {}),
    ...(Array.isArray(business) && business.length ? { business_proof_images: business as string[] } : {}),
  };
}

/** 全款收款：登记 SELL 事件，金额作为 PROFIT 份额入账。 */
export async function collectFullPayment(input: CollectPaymentInput): Promise<void> {
  const { sourceOrderId, values, isConsignment, idempotencyKey, draftDate } = input;
  await ordersApi.stockSale(sourceOrderId, {
    ...paymentFields(input, values.amount),
    amount: values.amount as string,
    occurred_on: draftDate,
    note: values.cashflow_note as string | undefined,
    bound_phone: values.bound_phone as string | undefined,
    bound_phone_owner: values.bound_phone_owner as string | undefined,
    ...(isConsignment && values.sale_amount != null && String(values.sale_amount) !== "" ? { sale_amount: String(values.sale_amount) } : {}),
  }, idempotencyKey);
}

export function saleSchedule(values: Record<string, unknown>, draftDate: string) {
  return serializeInstallmentSchedule(
    values.installment_schedule as Array<{ due_on?: unknown }> | undefined,
    (value) => value && typeof value === "object" && "format" in value
      ? (value as { format: (template: string) => string }).format("YYYY-MM-DD")
      : draftDate,
  );
}

export function installmentSaleError(values: Record<string, unknown>, draftDate: string, schedule: ReturnType<typeof saleSchedule>) {
  if (draftDate > today()) return "分期售出日期不能晚于今天";
  if (sumMoney([values.amount, values.service_fee]) === "0.00") return "分期总应收必须大于 0";
  if (values.periods != null && schedule.length !== repaymentPeriods(values.periods, values.down_payment)) {
    return "分期计划与期数不一致，请核对到期日";
  }
  const early = schedule.find((term) => term.due_on < draftDate);
  if (early) return `第 ${early.period_no + downPaymentPeriods(values.down_payment)} 期到期日不能早于售出日期`;
}

/** 分期收款：建立库存分期出售合同（STOCK_SALE），并在确立时收首付（期次 0）。 */
export async function collectInstallmentPayment(input: CommonPayment, schedule: ReturnType<typeof saleSchedule>): Promise<void> {
  const { sourceOrderId, values, idempotencyKey, draftDate } = input;
  const firstDueOn = schedule[0]?.due_on ?? draftDate;
  await installmentsApi.stockSale({
    ...paymentFields(input, values.down_payment),
    order_id: sourceOrderId,
    adjust_final_period: true,
    // 提号账号进入库存后，分期售出统一按库存分期出售处理（代挂售出仅全款，不在本表单分期）。
    contract_type: "STOCK_SALE",
    principal: sumMoney([values.amount ?? 0]),
    down_payment: sumMoney([values.down_payment ?? 0]),
    service_fee: sumMoney([values.service_fee ?? 0]),
    periods: repaymentPeriods(values.periods ?? 1, values.down_payment),
    per_period_service_fee: sumMoney([values.per_period_service_fee ?? 0]),
    per_period: sumMoney([values.per_period ?? 0]),
    first_due_on: firstDueOn,
    paid_on: draftDate,
    schedule,
    note: values.note as string | undefined,
  }, idempotencyKey);
}
