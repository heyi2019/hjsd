import { Form, Input, Radio } from "antd";
import { useId } from "react";
import { normalizeError } from "@/shared/api/client";
import { poolsApi } from "@/shared/api/pools.api";
import { transfersApi } from "@/shared/api/transfers.api";
import type { Cashflow } from "@/shared/api/types/finance";
import { ResponsibleEmployeeSelect } from "@/shared/forms/ResponsibleEmployeeSelect";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { BusinessActionModal, ErrorBanner, InlineError, MoneyText, PermissionButton, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";
import { EmployeeDirectoryError } from "../shared/EmployeeDirectoryError";
import { poolOptions } from "../shared/poolOptions";

type RepairValues = Parameters<typeof transfersApi.repair>[1];

export function TransferRepairModal({ row, poolName, onClose, onSaved }: {
  row: Cashflow; poolName: string; onClose: () => void; onSaved: () => void;
}) {
  const id = useId();
  const write = useAsyncAction();
  const session = useRequestSession(row.flow_no);
  const countRequired = write.error?.details?.field === "included_in_count";
  const pools = useReferenceList("pools", poolsApi.list);
  const staff = useEmployeeOptions();
  const options = poolOptions(pools.items).filter(option => !option.disabled && option.value !== row.pool_id);
  const ready = pools.settled && !pools.loading && !pools.error && staff.settled && !staff.loading && !staff.error;
  const submit = (values: RepairValues) => {
    const transferId = row.source_id;
    if (!ready || !transferId || !options.some(option => option.value === values.counterpart_pool_id)) return;
    const token = session.current();
    void write.run(async () => {
      await transfersApi.repair(transferId, { ...values, reason: values.reason.trim() });
      if (!session.isCurrent(token)) return;
      appMessage.success("划转对端流水已补录");
      onSaved();
    });
  };
  return <BusinessActionModal open title="补录对端流水" size="compact" h5Sheet="adaptive"
    closable={!write.pending} maskClosable={!write.pending} onCancel={() => { if (!write.isPending()) onClose(); }}
    footer={<PermissionButton permission="finance.transfer" type="primary" form={id} htmlType="submit"
      loading={write.pending} disabled={!ready || !options.length}>确认补录</PermissionButton>}>
    <InlineError error={write.error} />
    {Boolean(pools.error) && <ErrorBanner error={normalizeError(pools.error)} onRetry={() => void pools.reload().catch(() => undefined)} />}
    <EmployeeDirectoryError error={staff.error} reload={staff.reloadFresh} />
    <p>{row.occurred_on} · {poolName} · {row.flow_no}</p>
    <p>将按原日期在所选账户补记{row.direction === "OUT" ? "划入" : "划出"} <MoneyText value={row.amount} yuan strong />，请先核对原始凭证。</p>
    {ready && !options.length && <p role="alert">没有其他可用资金账户</p>}
    <Form<RepairValues> layout="vertical" id={id} disabled={write.pending} onFinish={submit}
      onValuesChange={changed => { if ("counterpart_pool_id" in changed) write.clearError(); }}>
      <Form.Item name="counterpart_pool_id" label="对方账户" rules={[{ required: true, message: "请选择对方账户" },
        { validator: (_, value) => value == null || options.some(option => option.value === value)
          ? Promise.resolve() : Promise.reject(new Error("账户已不可用，请重新选择")) }]}>
        <Select options={options} loading={pools.loading} placeholder="选择对方账户" />
      </Form.Item>
      {countRequired && <Form.Item name="included_in_count" label="当日实盘" preserve={false}
        extra={write.error?.details?.calibrated === false ? "当前仅登记差异，以下影响在转为校准后生效。" : undefined}
        rules={[{ required: true, message: "请选择是否已计入实盘" }]}>
        <Radio.Group>
          <Radio value={true}>已计入，余额不变</Radio>
          <Radio value={false}>未计入，余额{row.direction === "OUT" ? "增加" : "减少"} <MoneyText value={row.amount} yuan /></Radio>
        </Radio.Group>
      </Form.Item>}
      <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={staff.activeEmployees} />
      <Form.Item name="reason" label="补录原因" rules={[{ required: true, whitespace: true, message: "请填写补录原因" }]}>
        <Input.TextArea rows={2} />
      </Form.Item>
    </Form>
  </BusinessActionModal>;
}
