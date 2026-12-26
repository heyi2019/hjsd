import { H5TransferPreview } from "@h5/finance/transfers/H5TransferPreview";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form, Input } from "antd";
import { DateField, MoneyInput, Select, dateValueFromEvent, dateValueProps } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today } from "../../shared/lib/format";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { TransferAccountPreview } from "./TransferAccountPreview";
import { useMemo } from "react";
import { FundsActionModal } from "../shared/FundsActionModal";
import { distinguishPools } from "../shared/poolOptions";
import { EvidenceImagesField } from "../../business/shared/forms/EvidenceImagesField";

export function TransferModal({ ctrl }: { ctrl: Pick<FinancePageController["transfer"], "transferOpen" | "closeTransfer" | "transferForm" | "submitTransfer" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady" | "balances"> }) {
  const mobile = useH5Viewport();
  const { transferOpen, closeTransfer, transferForm, submitTransfer, write, pools, employees } = ctrl;
  const rows = useMemo(() => distinguishPools(pools), [pools]);
  const source = Form.useWatch<number>("source_pool_id", transferForm);
  const target = Form.useWatch<number>("target_pool_id", transferForm);
  const choices = (other?: number) => rows.map(pool => ({
    value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" || pool.id === other,
  }));
  const noteField = <CfgItem name="note" label="说明">
    <Input placeholder={mobile ? "填写划转说明" : undefined} />
  </CfgItem>;
  return (
    <FundsActionModal h5FormCards
      proofField={<EvidenceImagesField name="proof_images" title="划转凭证" wideUpload ocrAmountField="amount" />}
      title={mobile ? "划转" : "资金账户划转"} fieldCount={6}
      desktopPolish={{ hint: "划出与划入金额相同，资金总额不变。" }}
      afterOperator={!mobile && noteField}
      open={transferOpen} onCancel={closeTransfer}
      scope="FUNDTRANSFER" form={transferForm} onFinish={submitTransfer}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["source_pool_id", "target_pool_id"] }}
      initialValues={{ occurred_on: today() }}
      intro={transferOpen && (mobile
        ? ctrl.fundsReady && (source != null || target != null) &&
          <H5TransferPreview source={source} target={target} pools={rows} balances={ctrl.balances} />
        : <TransferAccountPreview source={source} target={target} pools={rows}
            balances={ctrl.fundsReady ? ctrl.balances : undefined} />)}
      write={write} permission="finance.transfer" submitLabel="确认划转" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      <CfgItem name="source_pool_id" fixedLabel="转出资金账户" rules={[{ required: true }]}><Select placeholder="选择转出账户" options={choices(target)} /></CfgItem>
      <CfgItem name="target_pool_id" fixedLabel="转入资金账户" rules={[{ required: true }]}><Select placeholder="选择转入账户" options={choices(source)} /></CfgItem>
      <CfgItem name="amount" label="划转金额" rules={requiredPositiveMoneyRules("划转金额")}><MoneyInput prefix={mobile ? undefined : "¥"} suffix={mobile ? undefined : ""}
        placeholder={mobile ? "填写划转金额" : undefined} /></CfgItem>
      <CfgItem hidden name="occurred_on" label="划转日期" rules={[{ required: true }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}><DateField /></CfgItem>
      {mobile && noteField}
    </FundsActionModal>
  );
}
