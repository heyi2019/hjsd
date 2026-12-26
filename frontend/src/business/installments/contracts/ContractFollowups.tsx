import { useEffect, useState } from "react";
import { Collapse, Form, Input, Space, Typography } from "antd";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { installmentsApi } from "@/shared/api/installments.api";
import type { CollectionFollowup, CollectionFollowupDraft, Installment } from "@/shared/api/types/installments";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { FieldConfigScope, useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { CustomFieldSections } from "@/shared/forms/configurable-field/custom-fields";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { compareMoney } from "@/shared/lib/money";
import { requiredPositiveMoneyRules } from "@/shared/lib/validators";
import { useSession } from "@/shared/state/session";
import { DateField, InlineError, MoneyInput, MoneyText, PermissionButton, Select, StatusTag, dateValueFromEvent, dateValueProps } from "@/shared/ui";

export function ContractFollowups({ contract }: { contract: Installment }) {
  const { dataOwnerKey } = useSession();
  return <Collapse className="contract-followups" items={[{
    key: "history", label: "催收跟进",
    children: <FollowupHistory key={`${dataOwnerKey}/${contract.id}/${contract.paid_amount}`} contract={contract} />,
  }]} />;
}

function FollowupHistory({ contract }: { contract: Installment }) {
  const { can } = useSession();
  const session = useRequestSession(contract.id);
  const [rows, setRows] = useState<CollectionFollowup[]>([]);
  const { config } = useOrderFormConfig(rows.some(row => Object.keys(row.form_extra ?? {}).length) ? "INSTFOLLOW" : undefined);
  const [editing, setEditing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [form] = Form.useForm<CollectionFollowupDraft>();
  const promise = Form.useWatch("result", form) === "承诺还款";
  const draft = useIdempotencyDraft();
  const action = useAsyncAction();
  const [loadError, setLoadError] = useState<NormalizedError | null>(null);
  const writable = can("installment.pay") && ["ACTIVE", "PENDING", "OVERDUE"].includes(contract.status)
    && compareMoney(contract.remaining_receivable, "0") === 1;
  useEffect(() => {
    const token = session.start();
    setLoadError(null);
    void installmentsApi.followups(contract.id).then(history => {
      if (!session.isCurrent(token)) return;
      setRows(history);
      setLoaded(true);
    }).catch(error => {
      if (session.isCurrent(token)) setLoadError(normalizeError(error));
    });
  }, [attempt, contract.id, session]);

  const save = (values: CollectionFollowupDraft) => action.run(async () => {
    const token = session.current();
    const row = await installmentsApi.addFollowup(contract.id, {
      result: values.result, note: values.note.trim(), next_at: values.next_at || null,
      promised_on: promise ? values.promised_on : null, promised_amount: promise ? values.promised_amount : null,
      form_extra: formExtraOrUndefined(values.form_extra),
      previous_id: rows[0]?.id ?? null,
    }, draft.get().key);
    if (!session.isCurrent(token)) return;
    setRows(previous => [row, ...previous]);
    setEditing(false);
    draft.reset();
  });

  return <>
    <InlineError error={loadError ?? action.error} />
    {!loaded && (loadError ? <PermissionButton permission="installment.read" onClick={() => setAttempt(value => value + 1)}>重新加载跟进记录</PermissionButton> : "正在加载跟进记录…")}
    {loaded && writable && !editing && <PermissionButton permission="installment.pay" onClick={() => setEditing(true)}>登记跟进</PermissionButton>}
    {loaded && writable && editing && <FieldConfigScope scope="INSTFOLLOW" active><Form form={form} layout="vertical" disabled={action.pending} preserve={false}
      className="contract-followups__form" onValuesChange={draft.reset} onFinish={save}>
      <CfgItem alwaysActive alwaysRequired label="跟进结果" name="result" rules={[{ required: true, message: "请选择跟进结果" }]}>
        <Select options={["已联系", "未接通", "承诺还款", "拒绝还款"].map(value => ({ value, label: value }))} />
      </CfgItem>
      {can("notification.read") && <Form.Item label="下次跟进时间" name="next_at" extra="到时在工作台提醒你，留空取消上次安排">
        <Input type="datetime-local" />
      </Form.Item>}
      {promise && <>
        <Form.Item label="承诺还款日期" name="promised_on" getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}
          rules={[{ required: true, message: "请选择承诺还款日期" }]} extra="不改变原到期日。回款按承诺登记顺序抵扣"><DateField /></Form.Item>
        <Form.Item label="承诺金额" name="promised_amount" rules={requiredPositiveMoneyRules("承诺金额")}><MoneyInput /></Form.Item>
      </>}
      <CfgItem alwaysActive alwaysRequired className="contract-followups__note" label="沟通备注" name="note" rules={[{ required: true, whitespace: true, message: "请填写沟通备注" }]}>
        <Input.TextArea rows={3} maxLength={2000} />
      </CfgItem>
      <CustomFieldSections />
      <Space>
        <PermissionButton type="primary" htmlType="submit" permission="installment.pay" loading={action.pending}>保存跟进</PermissionButton>
        <PermissionButton permission="installment.pay" disabled={action.pending} onClick={() => { setEditing(false); action.clearError(); draft.reset(); }}>取消</PermissionButton>
      </Space>
    </Form></FieldConfigScope>}
    {loaded && !rows.length && <Typography.Paragraph type="secondary">暂无跟进记录</Typography.Paragraph>}
    {rows.map((row, index) => <article key={row.id}>
      <strong>{row.result}</strong> · {row.employee} · {formatDateTimeMinute(row.created_at)}
      <div className="contract-followups__note">{row.note}</div>
      {buildFormExtraDisplay(row.form_extra, Object.values(config)).map(field =>
        <div key={field.key}>{field.label} {formatExtraDisplayValue(field.value, config[field.key]?.options)}</div>)}
      {row.promised_on && <div>承诺 {row.promised_on} 还款 <MoneyText yuan value={row.promised_amount} /></div>}
      {row.fulfillment && <div className="contract-followups__progress">
        <StatusTag status={row.fulfillment.status} label={row.fulfillment.status}
          color={{ 已失约: "red", 已履约: "green", 部分履约: "orange", 待履约: "blue" }[row.fulfillment.status]} />
        {row.fulfillment.late && <span>逾期补足</span>}
        <span>已抵扣 <MoneyText yuan value={row.fulfillment.paid} /></span>
        <span>还差 <MoneyText yuan value={row.fulfillment.remaining} /></span>
      </div>}
      {row.next_at && <div>{index || !writable ? "当时安排" : "下次跟进"} {formatDateTimeMinute(row.next_at)}</div>}
    </article>)}
  </>;
}
