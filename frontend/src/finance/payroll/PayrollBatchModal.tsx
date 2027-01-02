import { Alert, Form, Space, Typography } from "antd";
import dayjs from "dayjs";
import { useEffect, useState } from "react";
import { payrollApi, type PayrollBatch, type PayrollPreview } from "@/shared/api/payroll.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { DateField, InlineError, MoneyText, PermissionButton } from "@/shared/ui";

export function PayrollBatchModal({ canConfirm, close, select }: {
  canConfirm: boolean; close: () => void; select: (key: string) => void;
}) {
  const previous = dayjs().subtract(1, "month");
  const [start, setStart] = useState(previous.startOf("month").format("YYYY-MM-DD"));
  const [end, setEnd] = useState(previous.endOf("month").format("YYYY-MM-DD"));
  const [history, setHistory] = useState<PayrollBatch[]>();
  const [preview, setPreview] = useState<PayrollPreview>();
  const session = useRequestSession("payroll-batch");
  const action = useAsyncAction();
  const { run } = action;
  useEffect(() => {
    const { token, signal } = session.startRead();
    void Promise.resolve().then(() => session.isCurrent(token) ? run(() => payrollApi.batches(signal)) : undefined).then(value => {
      if (session.isCurrent(token) && value) setHistory(value);
    });
  }, [session, run]);
  const today = dayjs().format("YYYY-MM-DD");
  const conflict = history?.find(row => start <= row.end && end >= row.start);
  const invalid = start > end || end >= today || !!conflict;
  const submit = async () => {
    if (invalid || !history || !canConfirm) return;
    const token = session.current();
    if (preview) {
      const result = await action.run(() => payrollApi.confirmBatch(start, end, preview.revision));
      if (!session.isCurrent(token)) return;
      if (result) select(start);
      else if (!action.isPending()) setPreview(undefined);
    } else {
      const result = await action.run(() => payrollApi.previewBatch(start, end));
      if (session.isCurrent(token) && result) setPreview(result);
    }
  };
  const button = canConfirm && <PermissionButton permission="payroll.confirm" type="primary" disabled={invalid || !history}
    loading={action.pending} onClick={() => void submit()}>{preview ? "确认全员核算" : "预览工资"}</PermissionButton>;
  return <BusinessActionModal open size="compact" title={canConfirm ? "核算工资" : "核算记录"}
    onCancel={() => { if (!action.isPending()) close(); }} footer={button || null} h5FooterAction={button}
    maskClosable={!action.pending} closable={!action.pending}>
    <InlineError error={action.error} />
    {canConfirm && <>
      <Form layout="vertical" disabled={action.pending}>
        {([["开始日期", start, setStart], ["结束日期", end, setEnd]] as const).map(([label, value, change]) =>
          <Form.Item key={label} label={label}>
            <DateField aria-label={label} value={dayjs(value)} allowClear={false} disabledDate={day => {
              const key = day.format("YYYY-MM-DD");
              return key >= today || !!history?.some(row => row.start <= key && key <= row.end);
            }} onChange={day => {
              if (day) { change(day.format("YYYY-MM-DD")); setPreview(undefined); action.clearError(); }
            }} />
          </Form.Item>)}
      </Form>
      {invalid && <Alert type="warning" showIcon message={conflict
        ? `${conflict.start} 至 ${conflict.end} 已核算，请调整日期或查看原记录`
        : "请选择昨天及以前的有效日期范围"} />}
      {preview && <>
        <Typography.Paragraph>{preview.items.length} 人，应发合计 <MoneyText value={preview.total} yuan strong /></Typography.Paragraph>
        {preview.items.map(row => <Typography.Paragraph key={row.user_id}>
          <strong>{row.user_name}</strong> · 应发 <MoneyText value={row.payable} yuan strong />
          <br />分润 {row.profit} · 奖金 {row.bonus} · 扣款 {row.deduction} · 结转 {row.carry}
        </Typography.Paragraph>)}
        <Alert type="warning" showIcon message="确认后锁定全工作室所选日期和分润，不能撤销或重复核算。此操作不付款，可分别登记发放和续发。" />
      </>}
    </>}
    <Typography.Title level={5}>历史核算周期</Typography.Title>
    <Space wrap>{history?.slice().reverse().map(row =>
      <PermissionButton key={row.key} permission="payroll.read" disabled={action.pending} onClick={() => select(row.key)}>
        {row.start} 至 {row.end}
      </PermissionButton>)}</Space>
    {history?.length === 0 && "暂无核算记录"}
  </BusinessActionModal>;
}
