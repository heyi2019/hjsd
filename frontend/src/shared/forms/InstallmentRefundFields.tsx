import { Form, Typography } from "antd";
import { poolsApi } from "../api/pools.api";
import { useReferenceList } from "../hooks/useReferenceList";
import { compareMoney } from "../lib/money";
import { MoneyInput, Select } from "../ui";
import { CfgItem } from "./configurable-field/items";

/** 分期终止的实际退款，两个入口共用同一组金额和账户校验。 */
export function InstallmentRefundFields({ paidAmount }: { paidAmount: string }) {
  const amount = Form.useWatch<string>("refund_amount");
  const { items, loading, error, settled, reload } = useReferenceList("pools", poolsApi.list);
  const active = items.filter((pool) => pool.status === "ACTIVE");
  const positive = amount != null && /^\d+(?:\.\d{1,2})?$/.test(amount) && compareMoney(amount, "0") === 1;
  return <>
    <CfgItem name="refund_amount" label="实际退款金额" alwaysActive alwaysRequired rules={[
      { required: true, message: "请填写实际退款金额" },
      { pattern: /^\d+(?:\.\d{1,2})?$/, message: "请输入非负金额，最多两位小数" },
      { validator: async (_, value) => {
        if (value && /^\d+(?:\.\d{1,2})?$/.test(value) && compareMoney(value, paidAmount) === 1) throw new Error("退款金额不能超过已收款金额");
      } },
    ]} extra={`已收款 ¥${paidAmount}，未退还部分保留在订单中。`}>
      <MoneyInput placeholder="请输入实际退款金额" />
    </CfgItem>
    <CfgItem name="refund_pool_id" label="退款账户" alwaysActive
      extra={error ? <Typography.Link onClick={() => void reload().catch(() => undefined)}>账户加载失败，重新加载</Typography.Link> : undefined}
      rules={[{ validator: async (_, value) => {
        if (positive && (!settled || loading || error || !active.some((pool) => pool.id === value))) throw new Error("请选择可用的退款账户");
      } }]}>
      <Select loading={loading} disabled={!positive || !settled || Boolean(error)} placeholder="请选择退款账户"
        options={active.map((pool) => ({ value: pool.id, label: pool.name }))} />
    </CfgItem>
  </>;
}
