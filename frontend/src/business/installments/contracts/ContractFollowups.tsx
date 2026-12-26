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

function revealReschedule(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: "nearest" });
}

export function ContractFollowups({ contract }: { contract: Installment }) {
  const { dataOwnerKey } = useSession();
  return <Collapse className="contract-followups" items={[{
    key: "history", label: "催收跟进",
    children: <FollowupHistory key={`${dataOwnerKey}/${contract.id}/${contract.paid_amount}/${contract.remaining_receivable}/${contract.status}`} contract={contract} />,
  }]} />;
}

function FollowupHistory({ contract }: { contract: Installment }) {
  const { can } = useSession();
  const session = useRequestSession(contract.id);
  const [rows, setRows] = useState<CollectionFollowup[]>([]);
  const { config } = useOrderFormConfig(rows.some(row => Object.keys(row.form_extra ?? {}).length) ? "INSTFOLLOW" : undefined);
  const [editor, setEditor] = useState<"new" | CollectionFollowup | null>(null);
  const editing = editor !== null;
  const source = editor === "new" ? null : editor;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [form] = Form.useForm<CollectionFollowupDraft>();
  const promise = Form.useWatch("result", form) === "承诺还款" || Boolean(source);
  const draft = useIdempotencyDraft();
  const latestMine = rows.find(row => row.is_mine !== false);
  const action = useAsyncAction();
  const [loadError, setLoadError] = useState<NormalizedError | null>(null);
  const writable = can("installment.pay") && contract.available_actions.includes("pay")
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
      rescheduled_from: source?.id,
      result: source ? "承诺还款" : values.result, note: values.note.trim(), next_at: values.next_at || null,
      promised_on: promise ? values.promised_on : null, promised_amount: source?.fulfillment?.remaining ?? (promise ? values.promised_amount : null),
      form_extra: formExtraOrUndefined(values.form_extra),
      previous_id: rows[0]?.id ?? null,
    }, draft.get().key);
    if (!session.isCurrent(token)) return;
    if (source) {
      setLoaded(false);
      setRows([]);
      setAttempt(value => value + 1);
    } else setRows(previous => [row, ...previous]);
    setEditor(null);
    draft.reset();
  });

  return <>
    <InlineError error={loadError ?? action.error} />
    {!loaded && (loadError ? <PermissionButton permission="installment.read" onClick={() => setAttempt(value => value + 1)}>重新加载跟进记录</PermissionButton> : "正在加载跟进记录…")}
    {loaded && writable && !editing && <PermissionButton permission="installment.pay" onClick={() => setEditor("new")}>登记跟进</PermissionButton>}
    {loaded && writable && editing && <FieldConfigScope scope="INSTFOLLOW" active><Form form={form} layout="vertical" disabled={action.pending} preserve={false}
      initialValues={source ? { result: "承诺还款", promised_amount: source.fulfillment?.remaining } : {}}
      className="contract-followups__form" onValuesChange={draft.reset} onFinish={save}>
      {source && <div className="contract-followups__note" ref={revealReschedule}>
        <strong>重新约期</strong> · 原承诺日 {source.promised_on} · 转入 <MoneyText yuan value={source.fulfillment?.remaining} />
      </div>}
      <CfgItem alwaysActive alwaysRequired label="跟进结果" name="result" rules={[{ required: true, message: "请选择跟进结果" }]}>
        <Select disabled={Boolean(source) || action.pending} options={["已联系", "未接通", "承诺还款", "拒绝还款"].map(value => ({ value, label: value }))} />
      </CfgItem>
      {can("notification.read") && <Form.Item label="下次跟进时间" name="next_at" extra="到时在工作台提醒你，留空取消我上次的安排，不影响其他员工">
        <Input type="datetime-local" />
      </Form.Item>}
      {promise && <>
        <Form.Item label={source ? "新承诺日期" : "承诺还款日期"} name="promised_on" getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}
          rules={[{ required: true, message: "请选择承诺还款日期" }]} extra={source ? "保留原失约记录，不改变合约到期日。新承诺按本次登记时间排队抵扣" : "不改变原到期日。回款按承诺登记顺序抵扣"}><DateField /></Form.Item>
        <Form.Item label="承诺金额" name="promised_amount" rules={requiredPositiveMoneyRules("承诺金额")}><MoneyInput disabled={Boolean(source) || action.pending} /></Form.Item>
      </>}
      <CfgItem alwaysActive alwaysRequired className="contract-followups__note" label="沟通备注" name="note" rules={[{ required: true, whitespace: true, message: "请填写沟通备注" }]}>
        <Input.TextArea rows={3} maxLength={2000} />
      </CfgItem>
      <CustomFieldSections />
      <Space>
        <PermissionButton type="primary" htmlType="submit" permission="installment.pay" loading={action.pending}>{source ? "确认重新约期" : "保存跟进"}</PermissionButton>
        <PermissionButton permission="installment.pay" disabled={action.pending} onClick={() => { setEditor(null); action.clearError(); draft.reset(); }}>取消</PermissionButton>
      </Space>
    </Form></FieldConfigScope>}
    {loaded && !rows.length && <Typography.Paragraph type="secondary">暂无跟进记录</Typography.Paragraph>}
    {rows.map(row => <article key={row.id}>
      <strong>{row.result}</strong> · {row.employee} · {formatDateTimeMinute(row.created_at)}
      <div className="contract-followups__note">{row.note}</div>
      {buildFormExtraDisplay(row.form_extra, Object.values(config)).map(field =>
        <div key={field.key}>{field.label} {formatExtraDisplayValue(field.value, config[field.key]?.options)}</div>)}
      {row.rescheduled_from && <div>由 {rows.find(previous => previous.id === row.rescheduled_from)?.promised_on} 的失约承诺转入</div>}
      {row.promised_on && <div>承诺 {row.promised_on} 还款 <MoneyText yuan value={row.promised_amount} /></div>}
      {row.fulfillment && <div className="contract-followups__progress">
        <StatusTag status={row.fulfillment.status} label={row.fulfillment.status === "已重新约期" ? "已失约 · 已重新约期" : row.fulfillment.status}
          color={{ 已重新约期: "default", 无需催收: "default", 已失约: "red", 已履约: "green", 部分履约: "orange", 待履约: "blue" }[row.fulfillment.status]} />
        {row.fulfillment.late && <span>逾期补足</span>}
        <span>已抵扣 <MoneyText yuan value={row.fulfillment.paid} /></span>
        {compareMoney(row.fulfillment.remaining, "0") === 1 &&
          <span>待催收 <MoneyText yuan value={row.fulfillment.remaining} /></span>}
      </div>}
      {writable && !editing && row.fulfillment?.status === "已失约" &&
        <PermissionButton permission="installment.pay" onClick={() => setEditor(row)}>重新约期</PermissionButton>}
      {row.next_at && <div>{writable && row.id === latestMine?.id ? "我的下次跟进" : "当时安排"} {formatDateTimeMinute(row.next_at)}</div>}
    </article>)}
  </>;
}
