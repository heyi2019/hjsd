import { hasRefund, refundIssue } from "./refundRules";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useFieldConfig } from "@/shared/forms/configurable-field/context";
import { fieldLabel } from "@/shared/forms/configurable-field/rules";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { Form, Typography } from "antd";
import { poolsApi } from "@/shared/api/pools.api";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { hundredths, formatHundredths } from "@/shared/lib/money";
import { MoneyInput, Select } from "@/shared/ui";
import { CfgItem } from "@/shared/forms/configurable-field/items";

/** 分期终止的实际退款，两个入口共用同一组金额和账户校验。 */
export function InstallmentRefundFields({ paidAmount }: { paidAmount: string }) {
  const mobile = useH5Viewport();
  const configuredLabel = fieldLabel(useFieldConfig(), "refund_amount", "实际退款金额");
  const label = mobile && configuredLabel === "实际退款金额" ? "退款金额" : configuredLabel;
  const { items, loading, error, settled, reload } = useReferenceList("pools", poolsApi.list);
  const active = activePoolList(items);
  const amount = Form.useWatch("refund_amount", Form.useFormInstance());
  const positive = hasRefund(amount);
  const paid = hundredths(paidAmount);
  const refund = hundredths(String(amount ?? ""));
  const summary = paid !== null && refund !== null && refund >= 0n && refund <= paid
    ? `已收款 ¥${paidAmount}，本次退款 ¥${formatHundredths(refund)}，保留在订单中 ¥${formatHundredths(paid - refund)}`
    : `已收款 ¥${paidAmount}`;
  return <>
    <CfgItem name="refund_amount" label={label} fixedLabel={label} alwaysActive alwaysRequired rules={[
      { required: true, message: mobile ? `请填写${label}` : "请填写实际退款金额" },
      { pattern: /^\d+(?:\.\d{1,2})?$/, message: "请输入非负金额，最多两位小数" },
      { validator: async (_, value) => {
        if (value && /^\d+(?:\.\d{1,2})?$/.test(value) && refundIssue(value, paidAmount, true) === "excess") throw new Error("退款金额不能超过已收款金额");
      } },
    ]} extra={summary}>
      <MoneyInput placeholder="无退款请填 0" />
    </CfgItem>
    {positive && <CfgItem name="refund_pool_id" label="退款账户" alwaysActive alwaysRequired={positive}
      extra={error ? <Typography.Link onClick={() => void reload().catch(() => undefined)}>账户加载失败，重新加载</Typography.Link> : undefined}
      rules={[{ required: positive, message: "请选择退款账户" }, { validator: async (_, value) => {
        if (value != null && (!settled || loading || error || !active.some((pool) => pool.id === value))) throw new Error("请选择可用的退款账户");
      } }]}>
      <Select allowClear loading={loading} disabled={!settled || Boolean(error)} placeholder="请选择退款账户"
        options={active.map((pool) => ({ value: pool.id, label: pool.name }))} />
    </CfgItem>}
  </>;
}
