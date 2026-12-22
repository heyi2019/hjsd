import { WalletOutlined } from "@ant-design/icons";
import { Form } from "antd";
import { useContext, useState, type ReactNode } from "react";
import type { Pool } from "../../../../shared/api/types/finance";
import { sumMoney } from "../../../../shared/lib/money";
import { moneyRules } from "../../../../shared/lib/validators";
import { BusinessRegistrationSection, MoneyInput, Select } from "../../../../shared/ui";
import { H5CreateContext } from "../../../../shared/ui/modals/BusinessRegistrationForm";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { fieldLabel } from "../../../../shared/forms/configurable-field/rules";
import { sectionLabel, useFieldConfig } from "../../../../shared/forms/configurable-field/context";
import { EvidenceImagesField } from "../../forms/EvidenceImagesField";
import { FinancePrimaryCard } from "./FinancePrimaryCard";
import { FinanceTotal } from "./FinanceTotal";

/** 回收/提号共用的买入资金区：主金额、资金账户和可选支出只保留一套实现。 */
export function PurchaseFinanceSection(props: {
  amountName: string;
  amountLabel: string;
  requiredMessage: string;
  description: string;
  pools: Pool[];
  financeExtras?: ReactNode;
  alwaysActive?: boolean;
  headerSummary?: boolean;
}) {
  const config = useFieldConfig();
  const mobileCreate = useContext(H5CreateContext);
  const [actionHost, setActionHost] = useState<HTMLDivElement | null>(null);
  const headerSummary = props.headerSummary && !mobileCreate;
  const amount = Form.useWatch(props.amountName);
  const expenseItems = Form.useWatch("expense_items") as Array<{ amount?: unknown }> | undefined;
  const totalCost = sumMoney([amount, ...(expenseItems ?? []).map((item) => item.amount)]);
  const resolvedAmountLabel = fieldLabel(config, props.amountName, props.amountLabel);

  const paymentProof = config.proof_images?.is_active && !config.proof_images.is_custom &&
    <EvidenceImagesField key={props.amountName} name="proof_images" title="支付凭证" wideUpload ocrAmountField={props.amountName} />;

  return (
    <BusinessRegistrationSection title={sectionLabel("FINANCE", "资金明细")} h5Icon={<WalletOutlined />}
      description={props.description} action={headerSummary ? (
        <div className="order-create-finance-actions">
          <div ref={setActionHost} />
          <FinanceTotal amount={totalCost} />
        </div>
      ) : mobileCreate && <div ref={setActionHost} />}>
      <FinancePrimaryCard actionHost={actionHost}>
        <CfgItem
          alwaysActive={props.alwaysActive}
          name={props.amountName}
          label={resolvedAmountLabel}
          rules={[{ required: true, message: props.requiredMessage }, ...moneyRules(resolvedAmountLabel, { maxIntegerDigits: 16 })]}
        >
          <MoneyInput placeholder="请输入金额" />
        </CfgItem>
        <CfgItem alwaysActive alwaysRequired fixedLabel="资金账户" name="payment_pool_id" rules={[{ required: true, message: "请选择资金账户" }]}>
          <Select placeholder="请选择资金账户" options={props.pools.map((pool) => ({ value: pool.id, label: pool.name }))} />
        </CfgItem>
        {!mobileCreate && paymentProof}
      </FinancePrimaryCard>
      {mobileCreate && paymentProof}
      {props.financeExtras}
      {!headerSummary && <FinanceTotal amount={totalCost} />}
    </BusinessRegistrationSection>
  );
}
