import { DetailLoading } from "@/shared/ui/PageLoading";
import { FixedForm } from "@/shared/ui/FixedForm";
import { ArrowRightOutlined, SwapOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { money } from "@/shared/lib/format";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { CashflowProof } from "../shared/ProofGallery";
import "./TransferRepairModal.css";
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
  const mobile = useH5Viewport();
  const { isVisible } = useListViewColumns("CASHFLOW");
  const [form] = Form.useForm<RepairValues>();
  const counterpart = Form.useWatch<number>("counterpart_pool_id", form);
  const outgoing = row.direction === "OUT";
  const write = useAsyncAction();
  const session = useRequestSession(row.flow_no);
  const countRequired = write.error?.details?.field === "included_in_count";
  const pools = useReferenceList("pools", poolsApi.list);
  const staff = useEmployeeOptions();
  const options = poolOptions(pools.items).filter(option => !option.disabled && option.value !== row.pool_id);
  const otherName = options.find(option => option.value === counterpart)?.label ?? "待选择";
  const loadingPools = !pools.settled || pools.loading;
  const loadingStaff = !staff.settled || staff.loading;
  const ready = !loadingPools && !pools.error && options.length > 0
    && !loadingStaff && !staff.error && staff.activeEmployees.length > 0;
  const submit = (values: RepairValues) => {
    const transferId = row.source_id;
    const other = options.find(option => option.value === values.counterpart_pool_id);
    if (!ready || !transferId || !other) return;
    const token = session.current();
    void write.run(async () => {
      await transfersApi.repair(transferId, { ...values, reason: values.reason.trim() });
      if (!session.isCurrent(token)) return;
      const route = outgoing ? [poolName, other.label] : [other.label, poolName];
      appMessage.success(mobile ? "划转对端流水已补录" : `划转对端流水已补录：${route.join(" → ")}，¥${money(row.amount)}`);
      onSaved();
    });
  };
  return <BusinessActionModal open title="补录对端流水"
    desktopPresentation={{ icon: <SwapOutlined aria-hidden /> }} size="compact"
    closable={!write.pending} maskClosable={!write.pending} onCancel={() => { if (!write.isPending()) onClose(); }}
    footer={<PermissionButton permission="finance.transfer" type="primary" form={id} htmlType="submit"
      loading={write.pending} disabled={!ready}>确认补录</PermissionButton>}>
    <InlineError error={write.error} />
    {mobile ? <>
      <p>{row.occurred_on} · {poolName} · {row.flow_no}</p>
      <p>将按原日期在所选账户补记{outgoing ? "划入" : "划出"} <MoneyText value={row.amount} yuan strong />，请先核对原始凭证。</p>
    </> : <section className="transfer-repair-summary" aria-label="原流水摘要">
      <div className="transfer-repair-meta">
        <strong>原流水</strong>
        <span>{row.occurred_on}</span>
        {isVisible("flow_no") && <CopyableValue inline label="原流水号" value={row.flow_no} />}
      </div>
      <div className="transfer-repair-route" aria-live="polite">
        <div><span>转出{!outgoing && "（补录）"}</span><strong>{outgoing ? poolName : otherName}</strong></div>
        <ArrowRightOutlined aria-hidden />
        <div><span>转入{outgoing && "（补录）"}</span><strong>{outgoing ? otherName : poolName}</strong></div>
      </div>
      <div className="transfer-repair-meta">
        <span>按原日期补记{outgoing ? "转入" : "转出"} <MoneyText value={row.amount} yuan strong tone={outgoing ? "income" : "expense"} /></span>
        {isVisible("proof_files") && <span className="transfer-repair-proof">原始凭证
          <CashflowProof number={row.flow_no} studio={row.ledger_type === "STUDIO"} files={row.proof_files} label="原始凭证" />
        </span>}
      </div>
    </section>}
    <FixedForm<RepairValues> fixedPurpose="correction" form={form} className={mobile ? undefined : "transfer-repair-form"} layout="vertical" id={id} disabled={write.pending} onFinish={submit}
      onValuesChange={changed => { if ("counterpart_pool_id" in changed) write.clearError(); }}>
      <Form.Item name="counterpart_pool_id" label="对方账户" rules={[{ required: true, message: "请选择对方账户" },
        { validator: (_, value) => value == null || options.some(option => option.value === value)
          ? Promise.resolve() : Promise.reject(new Error("账户已不可用，请重新选择")) }]}>
        {loadingPools ? <DetailLoading compact message="正在加载对方账户…" />
          : pools.error ? <ErrorBanner error={normalizeError(pools.error)} retryText="重试对方账户"
              onRetry={() => void pools.reload().catch(() => undefined)} />
          : !options.length ? <span role="alert">没有其他可用资金账户</span>
          : <Select showSearch={mobile ? undefined : true} optionFilterProp={mobile ? undefined : "label"} options={options} placeholder={mobile ? "选择对方账户" : "搜索或选择对方账户"} />}
      </Form.Item>
      {countRequired && <Form.Item name="included_in_count" className={mobile ? undefined : "transfer-repair-count"} label="当日实盘" preserve={false}
        extra={write.error?.details?.calibrated === false ? "当前仅登记差异，以下影响在转为校准后生效。" : undefined}
        rules={[{ required: true, message: "请选择是否已计入实盘" }]}>
        <Radio.Group>
          <Radio value={true}>已计入，余额不变</Radio>
          <Radio value={false}>未计入，余额{row.direction === "OUT" ? "增加" : "减少"} <MoneyText value={row.amount} yuan /></Radio>
        </Radio.Group>
      </Form.Item>}
      {loadingStaff || staff.error || !staff.activeEmployees.length ? (
        <Form.Item label="操作人">
          {loadingStaff ? <DetailLoading compact message="正在加载操作人…" />
            : staff.error ? <EmployeeDirectoryError error={staff.error} reload={staff.reloadFresh} />
            : <span role="alert">暂无可选的在职操作人</span>}
        </Form.Item>
      ) : <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={staff.activeEmployees} />}
      <Form.Item name="reason" label="补录原因" rules={[{ required: true, whitespace: true, message: "请填写补录原因" }]}>
        <Input.TextArea rows={2} placeholder={mobile ? undefined : "请说明缺失原因及核对依据，如已核对银行回单"} />
      </Form.Item>
    </FixedForm>
  </BusinessActionModal>;
}
