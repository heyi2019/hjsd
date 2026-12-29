import { activePoolList } from "@/shared/lib/referenceOptions";
import { useEffect, useMemo } from "react";
import { poolsApi } from "../../shared/api/pools.api";
import { useReferenceList } from "../../shared/hooks/useReferenceList";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { Form, Typography } from "antd";
import { Select } from "../../shared/ui";

type PaymentPoolProps = { previous?: number | null; label?: string };

export function usePaymentPools(active = true) {
  return useReferenceList("pools", poolsApi.list, active);
}

export function PaymentPoolField(props: PaymentPoolProps) {
  const pools = usePaymentPools();
  return <PaymentPoolSelect {...props} pools={pools} />;
}

export function PaymentPoolSelect({ previous, label = "本次收款账户", pools }: PaymentPoolProps & { pools: ReturnType<typeof usePaymentPools> }) {
  const form = Form.useFormInstance();
  const { items, settled, loading, error, reload } = pools;
  const active = useMemo(() => activePoolList(items), [items]);
  const ready = settled && !loading && !error;
  useEffect(() => {
    if (!ready) return;
    if (active.some((pool) => pool.id === form.getFieldValue("pool_id"))) return;
    const suggested = previous != null
      ? active.find((pool) => pool.id === previous)
      : active.find((pool) => pool.is_default) ?? (active.length === 1 ? active[0] : undefined);
    form.setFieldValue("pool_id", suggested?.id);
  }, [active, form, previous, ready]);
  return <CfgItem name="pool_id" label={label} fixedLabel={label} alwaysActive alwaysRequired
    extra={error ? <Typography.Link onClick={() => void reload().catch(() => undefined)}>账户加载失败，重新加载</Typography.Link> : undefined}
    rules={[{ required: true, message: `请选择${label}` }, { validator: async (_, value) => {
      if (!ready || (value != null && !active.some((pool) => pool.id === value))) throw new Error("请选择可用的收款账户");
    } }]}>
    <Select allowClear={false} loading={loading} disabled={ready ? undefined : true} placeholder="请选择收款账户"
      options={active.map((pool) => ({ value: pool.id, label: pool.name }))} />
  </CfgItem>;
}
