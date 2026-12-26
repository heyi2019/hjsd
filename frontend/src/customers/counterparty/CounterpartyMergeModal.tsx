import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PartyOption } from "@h5/shared/ui/H5PartyOption";
import { mergeSelection, PartyMergeDialog, reviewedChoice } from "../shared/PartyMergeDialog";
import { Alert, Form, Input } from "antd";
import { useCallback } from "react";
import { usePartySelectSearchInput } from "@/shared/forms/party-input/usePartySelectSearchInput";
import { usePartyOptionSearch } from "@/shared/forms/party-input/usePartyOptionSearch";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import type { Counterparty } from "@/shared/api/types/customers";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";

export function CounterpartyMergeModal({ source, onCancel, onMerged }: {
  source: Counterparty;
  onCancel: () => void;
  onMerged: () => void;
}) {
  const [form] = Form.useForm();
  const selected = Form.useWatch("target_counterparty_id", form) as ReturnType<typeof reviewedChoice> | undefined;
  const write = useAsyncAction();
  const session = useRequestSession(source.id);
  const mobile = useH5Viewport();
  const findCounterparties = useCallback((keyword: string) => counterpartiesApi.options(source.type, keyword, false, true), [source.type]);
  const { rows, error, loading, search, retry } = usePartyOptionSearch(findCounterparties);
  const { selectSearch } = usePartySelectSearchInput(search);

  const submit = (values: Record<string, unknown>) => write.run(async () => {
    const token = session.start();
    const { id, versions } = mergeSelection(source.revision, values.target_counterparty_id);
    await counterpartiesApi.merge(source.id, id, String(values.reason).trim(), versions);
    if (!session.isCurrent(token)) return;
    appMessage.success("合作方已合并，订单和押金关联已迁移");
    onMerged();
  });
  return <PartyMergeDialog
    sourceSummary={{ number: source.counterparty_no, name: source.display_name }}
    title={`合并合作方 · ${source.counterparty_no}`}
    scope="COUNTERPARTY" permission="counterparty.merge" open
    form={form} write={write} candidates={{ error, loading, retry }}
    onCancel={onCancel} onRefresh={onMerged} onFinish={submit}
  >
    <Alert type="warning" showIcon message={`仅可选择同类型的正常合作方。「${source.display_name}」的订单和押金关联将转入目标档案，重复角色会去重。来源档案只读，合并无法撤销。`} />
    <Form.Item name="target_counterparty_id" getValueFromEvent={reviewedChoice} label="目标合作方" rules={[{ required: true, message: "请选择目标合作方" }]}>
      <Select labelInValue showSearch filterOption={false} loading={loading} {...selectSearch}
        placeholder="搜索编号或名称"
        optionRender={({ data }) => mobile ? <H5PartyOption name={data.row.display_name}
          number={data.row.counterparty_no} contactHint={data.row.contact_hint} /> : [data.label, data.row.contact_hint].filter(Boolean).join(" · ")}
        options={rows.filter(row => row.id !== source.id).map(row => ({ value: row.id, label: `${row.counterparty_no} ${row.display_name}`, row }))} />
    </Form.Item>
    <Form.Item name="reason" label="合并原因" rules={[{ required: true, whitespace: true, message: "请填写合并原因" }]}>
      <Input.TextArea rows={2} maxLength={500} />
    </Form.Item>
    {selected && <p role="status">将 {source.counterparty_no} {source.display_name} 并入 {selected.label}，保留 {selected.label}{selected.contactHint ? `（${selected.contactHint}）` : ""}。</p>}
  </PartyMergeDialog>;
}
