import { StringDateField } from "@/shared/ui/DateField";
import { useMemo, useState } from "react";
import { Collapse, Form, Input, Skeleton, Space, Spin, Typography } from "antd";
import { isAxiosError } from "axios";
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
import { compareMoney, sumMoney } from "@/shared/lib/money";
import { requiredPositiveMoneyRules } from "@/shared/lib/validators";
import { useSession } from "@/shared/state/session";
import { DateField, InlineError, MoneyInput, MoneyText, PermissionButton, Select, StatusTag, dateValueFromEvent, dateValueProps } from "@/shared/ui";
import { useContractFollowups } from "../hooks/useContractFollowups";

function revealReschedule(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: "nearest" });
}

export function ContractFollowups({ contract }: { contract: Installment }) {
  const { dataOwnerKey } = useSession();
  const scope = `${dataOwnerKey}/${contract.id}`;
  const [expanded, setExpanded] = useState(false);
  return <Collapse className="contract-followups" onChange={keys => setExpanded(keys.includes("history"))} items={[{
    key: "history", label: "催收跟进",
    children: <FollowupHistory key={scope} scope={scope} contract={contract} expanded={expanded} />,
  }]} />;
}

type FollowupEditor = { source: CollectionFollowup | null; previousId: number | null };

export function FollowupHistory({ contract, scope, expanded, onFinish }: { contract: Installment; scope: string; expanded: boolean; onFinish?: () => void }) {
  const { can } = useSession();
  const session = useRequestSession(scope);
  const { rows, loaded, loading, error, reload, invalidate } = useContractFollowups(contract, scope, expanded);
  const { config } = useOrderFormConfig(rows.some(row => Object.keys(row.form_extra ?? {}).length) ? "INSTFOLLOW" : undefined);
  const [editor, setEditor] = useState<FollowupEditor | null>(null);
  const previousId = rows[0]?.id ?? null;
  const [opening, setOpening] = useState(Boolean(onFinish));
  if (opening && loaded) {
    setOpening(false);
    setEditor({ source: null, previousId });
  }
  const source = editor?.source;
  const rowsById = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows]);
  const available = useMemo(() => {
    const balance = sumMoney([contract.remaining_receivable, ...rows.map(row => `-${row.fulfillment?.remaining ?? "0"}`)]);
    return compareMoney(balance, "0") === 1 ? balance : "0.00";
  }, [contract.remaining_receivable, rows]);
  const latestSource = source && rowsById.get(source.id);
  const invalidSource = source && latestSource?.fulfillment?.status !== "已失约";
  const amountChanged = source && !invalidSource && source.fulfillment?.remaining !== latestSource?.fulfillment?.remaining;
  const ready = expanded && loaded && !loading && !error;
  const [form] = Form.useForm<CollectionFollowupDraft>();
  const promise = Form.useWatch("result", form) === "承诺还款" || Boolean(source);
  const draft = useIdempotencyDraft();
  const latestMine = rows.find(row => row.is_mine !== false);
  const action = useAsyncAction();
  const writable = can("installment.pay") && contract.available_actions.includes("pay")
    && compareMoney(contract.remaining_receivable, "0") === 1;
  const blocked = !ready || !writable || Boolean(invalidSource || amountChanged);
  const warning = invalidSource ? "原承诺已处理，无法继续重新约期。"
    : amountChanged ? "待催收金额已变化，请核对后使用最新金额。"
    : editor && editor.previousId !== previousId ? "跟进记录已更新，请核对最新记录后再保存。" : null;

  const save = (values: CollectionFollowupDraft) => action.run(async () => {
    if (blocked || !editor) return;
    if (editor.previousId !== previousId) setEditor({ ...editor, previousId });
    const token = session.current();
    try {
      await installmentsApi.addFollowup(contract.id, {
        rescheduled_from: source?.id,
        result: source ? "承诺还款" : values.result, note: values.note.trim(), next_at: values.next_at || null,
        promised_on: promise ? values.promised_on : null, promised_amount: source?.fulfillment?.remaining ?? (promise ? values.promised_amount : null),
        form_extra: formExtraOrUndefined(values.form_extra),
        previous_id: previousId,
      }, draft.get(previousId ?? 0).key);
    } catch (cause) {
      if (isAxiosError(cause) && cause.response?.status === 409) invalidate();
      throw cause;
    }
    invalidate();
    if (!session.isCurrent(token)) return;
    setEditor(null);
    draft.reset();
    onFinish?.();
  });

  return <>
    <InlineError error={error ?? (ready && warning ? { message: warning } : action.error)} />
    {error && <PermissionButton permission="installment.read" onClick={reload}>重新加载跟进记录</PermissionButton>}
    {loading && (loaded
      ? <Spin size="small" aria-label="正在刷新跟进记录" />
      : <div role="status" aria-label="正在加载跟进记录…"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>)}
    {loaded && writable && !editor && <PermissionButton permission="installment.pay" disabled={!ready} onClick={() => setEditor({ source: null, previousId })}>登记跟进</PermissionButton>}
    {loaded && writable && editor && <FieldConfigScope scope="INSTFOLLOW" active><Form form={form} layout="vertical" disabled={action.pending} preserve={false} clearOnDestroy
      initialValues={source ? { result: "承诺还款", promised_amount: source.fulfillment?.remaining } : {}}
      className="contract-followups__form" onValuesChange={draft.reset} onFinish={save}>
      {source && <div className="contract-followups__note" ref={revealReschedule}>
        <strong>重新约期</strong> · 原承诺日 {source.promised_on} · 转入 <MoneyText yuan value={source.fulfillment?.remaining} />
        {ready && amountChanged && latestSource && <PermissionButton permission="installment.pay" disabled={action.pending} onClick={() => {
          form.setFieldValue("promised_amount", latestSource.fulfillment?.remaining);
          setEditor({ source: latestSource, previousId });
          action.clearError();
          draft.reset();
        }}>使用最新金额 <MoneyText yuan value={latestSource.fulfillment?.remaining} /></PermissionButton>}
      </div>}
      <CfgItem alwaysActive alwaysRequired label="跟进结果" name="result" rules={[{ required: true, message: "请选择跟进结果" }]}>
        <Select disabled={Boolean(source) || action.pending} options={["已联系", "未接通", "承诺还款", "拒绝还款"].map(value => ({ value, label: value }))} />
      </CfgItem>
      {can("notification.read") && <Form.Item label="下次跟进时间" name="next_at" extra="到时在工作台提醒你，留空取消我上次的安排，不影响其他员工">
        <StringDateField withTime />
      </Form.Item>}
      {promise && <>
        <Form.Item label={source ? "新承诺日期" : "承诺还款日期"} name="promised_on" getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}
          rules={[{ required: true, message: "请选择承诺还款日期" }]} extra={source ? "保留原失约记录，不改变合约到期日。新承诺按本次登记时间排队抵扣" : "不改变原到期日。回款按承诺登记顺序抵扣"}><DateField /></Form.Item>
        <Form.Item label="承诺金额" name="promised_amount"
          extra={!source && ready ? `可承诺金额 ¥${available}` : undefined}
          rules={[...requiredPositiveMoneyRules("承诺金额"), {
            async validator(_, value) {
              if (!source && value && compareMoney(String(value), available) === 1)
                throw new Error(`承诺金额不能超过 ¥${available}`);
            },
          }]}>
          <MoneyInput disabled={Boolean(source) || action.pending} />
        </Form.Item>
      </>}
      <CfgItem alwaysActive alwaysRequired className="contract-followups__note" label="沟通备注" name="note" rules={[{ required: true, whitespace: true, message: "请填写沟通备注" }]}>
        <Input.TextArea rows={3} maxLength={2000} />
      </CfgItem>
      <CustomFieldSections />
      <Space>
        <PermissionButton type="primary" htmlType="submit" permission="installment.pay" disabled={blocked} loading={action.pending}>{source ? "确认重新约期" : "保存跟进"}</PermissionButton>
        <PermissionButton permission="installment.pay" disabled={action.pending} onClick={() => { setEditor(null); action.clearError(); draft.reset(); onFinish?.(); }}>取消</PermissionButton>
      </Space>
    </Form></FieldConfigScope>}
    {expanded && loaded && !error && !rows.length && <Typography.Paragraph type="secondary">暂无跟进记录</Typography.Paragraph>}
    {rows.map(row => <article key={row.id}>
      <strong>{row.result}</strong> · {row.employee} · {formatDateTimeMinute(row.created_at)}
      <div className="contract-followups__note">{row.note}</div>
      {buildFormExtraDisplay(row.form_extra, Object.values(config)).map(field =>
        <div key={field.key}>{field.label} {formatExtraDisplayValue(field.value, config[field.key]?.options)}</div>)}
      {row.rescheduled_from && <div>由 {rowsById.get(row.rescheduled_from)?.promised_on} 的失约承诺转入</div>}
      {row.promised_on && <div>承诺 {row.promised_on} 还款 <MoneyText yuan value={row.promised_amount} /></div>}
      {row.fulfillment && <div className="contract-followups__progress">
        <StatusTag status={row.fulfillment.status} label={row.fulfillment.status === "已重新约期" ? "已失约 · 已重新约期" : row.fulfillment.status}
          color={{ 已重新约期: "default", 无需催收: "default", 已失约: "red", 已履约: "green", 部分履约: "orange", 待履约: "blue" }[row.fulfillment.status]} />
        {row.fulfillment.late && <span>逾期补足</span>}
        <span>已抵扣 <MoneyText yuan value={row.fulfillment.paid} /></span>
        {compareMoney(row.fulfillment.remaining, "0") === 1 &&
          <span>待催收 <MoneyText yuan value={row.fulfillment.remaining} /></span>}
      </div>}
      {writable && !editor && row.fulfillment?.status === "已失约" &&
        <PermissionButton permission="installment.pay" disabled={!ready} onClick={() => setEditor({ source: row, previousId })}>重新约期</PermissionButton>}
      {row.next_at && <div>{writable && row.id === latestMine?.id ? "我的下次跟进" : "当时安排"} {formatDateTimeMinute(row.next_at)}</div>}
    </article>)}
  </>;
}
