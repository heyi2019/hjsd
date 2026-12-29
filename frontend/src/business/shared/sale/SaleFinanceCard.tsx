import { DetailLoading } from "@/shared/ui/PageLoading";
import { downPaymentPeriods } from "./installmentSchedule";
import { MAX_INSTALLMENT_PERIODS, validInstallmentPeriods } from "../../../shared/api/types/installments";
import { useContext } from "react";
import { WalletOutlined } from "@ant-design/icons";
import { H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { H5SalePlan } from "@h5/business/shared/sale/H5SaleFinance";
import { Input, Radio } from "antd";
import type { SaleInstallmentPlan } from "../../../shared/api/installments.api";
import type { Pool } from "../../../shared/api/types/finance";
import { AdaptiveFormGrid, BusinessRegistrationGroup, BusinessRegistrationSection, MoneyInput, MoneyText, Select } from "../../../shared/ui";
import { compareMoney } from "../../../shared/lib/money";
import { moneyRules } from "../../../shared/lib/validators";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { fieldLabel } from "@/shared/forms/configurable-field/rules";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { EvidenceImagesField, FundEvidenceField } from "../forms/EvidenceImagesField";
import { InstallmentScheduleFields } from "../forms/InstallmentScheduleFields";

export function SaleFinanceCard({
  isConsignment,
  paymentMethod,
  saleAmount,
  downPayment,
  perPeriod,
  plan,
  pools,
  lookupLoading,
  lookupFailed,
  beginPlanEdit,
  finishPlanEdit,
  resolvePaymentChange,
}: {
  isConsignment: boolean;
  paymentMethod: string;
  saleAmount: unknown;
  downPayment: unknown;
  perPeriod: unknown;
  plan: SaleInstallmentPlan | null;
  pools: Pool[];
  lookupLoading: boolean;
  lookupFailed: boolean;
  beginPlanEdit: (field: "per_period" | "per_period_service_fee") => void;
  finishPlanEdit: (field: "per_period" | "per_period_service_fee") => void;
  resolvePaymentChange: (next: string) => string;
}) {
  const cards = useContext(H5FormCardsContext);
  const config = useFieldConfig();
  const payment = config.proof_images;
  const business = config.business_proof_images;
  const businessProof = business?.is_active && !business.is_custom && (
    <EvidenceImagesField name="business_proof_images" title="业务凭证" inlineProof />
  );
  const offset = downPaymentPeriods(downPayment);
  const full = paymentMethod === "FULL";
  const poolField = lookupLoading ? <DetailLoading compact message="正在加载资金账户…" />
    : lookupFailed ? <span className="muted">收款资料暂不可用</span>
    : <Select placeholder={full ? undefined : "首付收款资金账户"}
        options={pools.map(pool => ({ value: pool.id, label: pool.name }))} notFoundContent="暂无可用资金账户" />;
  const hasReceipt = full ? compareMoney(String(saleAmount ?? ""), "0") !== 0
    : compareMoney(String(downPayment ?? "0"), "0") === 1;
  const proof = payment?.is_active && !payment.is_custom && hasReceipt && (
    <FundEvidenceField key={paymentMethod} title="支付凭证"
      amountField={full ? "amount" : "down_payment"} />
  );
  const recordLabel = fieldLabel(config, "sale_amount", "售出金额（仅记录）");
  const compactRecordLabel = !cards && recordLabel === "售出金额（仅记录）";
  const showCommission = cards && isConsignment;
  const displayPlan = plan?.per_period_matches === false ? null : plan;
  const lastPeriodHint = !cards && displayPlan && perPeriod != null && compareMoney(String(perPeriod), String(displayPlan.last_period)) !== 0
    ? `最后一期：${displayPlan.last_period} 元`
    : undefined;
  const paymentChoice = !isConsignment && (
    <CfgItem name="payment_method" getValueFromEvent={event => resolvePaymentChange(event.target.value)} label="付款方式" initialValue="FULL" className={cards ? undefined : "sale-payment-choice"}>
      <Radio.Group aria-label="付款方式" className={cards ? "h5-form-choice" : undefined} optionType="button" buttonStyle="solid" />
    </CfgItem>
  );
  const commissionNote = cards ? <span className="h5-sale-commission-note">仅佣金入账</span> : (
    <div className="sale-commission-note">售出金额仅作记录，按代挂利润入账<span>全款</span></div>
  );
  return <>
    <BusinessRegistrationSection title="资金明细" h5Icon={<WalletOutlined />} className="inventory-sale-cashflow"
      action={isConsignment ? commissionNote : !cards && paymentChoice}
      description={paymentMethod !== "FULL" ? "出售时选择分期，系统会建立对应的售出分期合同，并将账号标记为“分期中”。" : undefined}>
      <AdaptiveFormGrid>
        {isConsignment && (
          <CfgItem name="sale_amount" label={recordLabel} fixedLabel={compactRecordLabel ? "售出金额" : undefined} rules={moneyRules(recordLabel)}>
            <MoneyInput aria-label={recordLabel} placeholder={cards ? "请输入售出金额" : "代挂无买入价，此处仅作记录，不计入利润"} />
          </CfgItem>
        )}
        <CfgItem name="amount" label={isConsignment ? "利润" : "售出金额"} className={showCommission ? "h5-sale-commission" : undefined}
          rules={[{ required: true, message: isConsignment ? "请输入利润" : "请输入售出金额" }, ...moneyRules(isConsignment ? "利润" : "售出金额")]}>
          <MoneyInput placeholder={showCommission ? "请输入代挂佣金" : isConsignment ? "请输入利润（代挂佣金）" : "请输入金额"} />
        </CfgItem>
        {cards && paymentChoice}
        {paymentMethod === "FULL" ? (
          <>
            <CfgItem name="pool_id" label="资金账户" alwaysActive alwaysRequired rules={[{ required: true, message: "请选择资金账户" }]}>
              {poolField}
            </CfgItem>
            <CfgItem name="cashflow_note" label="资金明细备注">
              <Input placeholder={cards ? "可选填" : "填写收款备注（选填）"} />
            </CfgItem>
          </>
        ) : (
          <div className="inventory-sale-installment-fields--grid">
            <CfgItem name="down_payment" label="首付金额" initialValue="0" rules={[...moneyRules("首付金额"), { validator: async (_, value) => { const maximum = compareMoney(String(value || "0"), String(saleAmount ?? "")); if (maximum !== null && maximum > 0) throw new Error("首付不能为负数或超过售出金额"); } }]}><MoneyInput placeholder="没有首付填 0" /></CfgItem>
            <CfgItem name="pool_id" label="资金账户" alwaysActive alwaysRequired={Number(downPayment) > 0} rules={downPayment != null && Number(downPayment) > 0 ? [{ required: true, message: "请选择首付收款资金账户" }] : []}>
              {poolField}
            </CfgItem>
            <CfgItem name="service_fee" fixedLabel="服务费总额" initialValue="0" rules={moneyRules("服务费总额")}><MoneyInput placeholder="可选填" /></CfgItem>
            <CfgItem name="periods" label="分期期数" initialValue={1} dependencies={["down_payment"]}
              extra={offset ? "第 1 期为首付，余款从第 2 期开始" : undefined}
              rules={[{ validator: async (_, value) => {
                if (!validInstallmentPeriods(Number(value)) || Number(value) <= offset) {
                  throw new Error(`分期期数必须为 ${1 + offset} 至 ${MAX_INSTALLMENT_PERIODS} 的整数`);
                }
              } }]}>
              <Input suffix="期" inputMode="numeric" />
            </CfgItem>
            <CfgItem name="per_period_service_fee" label="每期服务费" rules={moneyRules("每期服务费")}>
              <MoneyInput placeholder="按服务费总额/余款期数计算" onFocus={() => beginPlanEdit("per_period_service_fee")} onBlur={() => finishPlanEdit("per_period_service_fee")} />
            </CfgItem>
            <CfgItem name="per_period" label="每期金额" rules={[{ required: true, message: "请输入每期金额" }, ...moneyRules("每期金额"), { validator: async () => { if (plan?.per_period_matches === false) throw new Error("每期金额与分期总额不匹配"); } }]} extra={lastPeriodHint}>
              <MoneyInput onFocus={() => beginPlanEdit("per_period")} onBlur={() => finishPlanEdit("per_period")} />
            </CfgItem>
            {!cards && <BusinessRegistrationGroup title="分期计划" className="inventory-sale-plan"
              action={displayPlan && <span className="sale-plan-totals">
                共 {displayPlan.periods + offset} 期 · {offset ? "余款每期" : "每期"} <MoneyText yuan value={displayPlan.per_period} /> · 待收合计 <MoneyText yuan value={displayPlan.total_schedule_amount} />
              </span>}>
              <InstallmentScheduleFields offset={offset} name="installment_schedule" />
            </BusinessRegistrationGroup>}
          </div>
        )}
        {!cards && proof}
      </AdaptiveFormGrid>
      {cards && proof}
    </BusinessRegistrationSection>
    {cards ? businessProof : businessProof && (
      <section className="business-registration-section">
        <AdaptiveFormGrid>{businessProof}</AdaptiveFormGrid>
      </section>
    )}
    {cards && paymentMethod === "INSTALLMENT" && <H5SalePlan offset={offset} plan={displayPlan} />}
  </>;
}
