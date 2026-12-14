import { MergeOutlined } from "@ant-design/icons";
import { Alert, Form, Input } from "antd";
import { useEffect, useId, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { counterpartiesApi, type CounterpartyOption } from "@/shared/api/customers.api";
import type { Counterparty } from "@/shared/api/types/customers";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ErrorBanner, InlineError, PermissionButton, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";

export function CounterpartyMergeModal({ source, onCancel, onMerged }: {
  source: Counterparty;
  onCancel: () => void;
  onMerged: () => void;
}) {
  const mobile = useH5Viewport();
  const formId = useId();
  const [form] = Form.useForm();
  const write = useAsyncAction();
  const session = useRequestSession(source.id);
  const [keyword, setKeyword] = useState("");
  const [retry, setRetry] = useState(0);
  const search = useRequestSession(keyword);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [rows, setRows] = useState<CounterpartyOption[] | null>(null);

  useEffect(() => {
    const token = search.start();
    setRows(null);
    setError(null);
    const timer = setTimeout(async () => {
      try {
        const results = await counterpartiesApi.options(source.type, keyword);
        if (search.isCurrent(token)) setRows(results.filter(row => row.id !== source.id));
      } catch (err) {
        if (!search.isCurrent(token)) return;
        setError(normalizeError(err));
        setRows([]);
      }
    }, keyword ? 300 : 0);
    return () => { clearTimeout(timer); search.invalidate(); };
  }, [source.type, source.id, keyword, retry, search]);

  const submit = (values: Record<string, unknown>) => write.run(async () => {
    const token = session.start();
    await counterpartiesApi.merge(source.id, Number(values.target_counterparty_id), String(values.reason).trim());
    if (!session.isCurrent(token)) return;
    appMessage.success("合作方已合并，订单和押金关联已迁移");
    onMerged();
  });
  const actions = (
    <CompactActions cancelDisabled={write.pending}>
      <PermissionButton permission="counterparty.manage" type="primary" danger htmlType="submit" form={formId} loading={write.pending}>
        确认合并
      </PermissionButton>
    </CompactActions>
  );
  return (
    <BusinessRegistrationModal
      h5Card open wrapClassName="customer-form-modal customer-merge-modal"
      desktopPresentation={{ icon: <MergeOutlined aria-hidden /> }}
      fieldCount={mobile ? undefined : 2}
      title={`合并合作方 · ${source.counterparty_no}`}
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (!write.isPending()) onCancel(); }}
      footer={actions} h5FooterAction={actions}
      formProps={{ id: formId, form, scope: "COUNTERPARTY", disabled: write.pending, colon: false, onFinish: submit }}
      renderContent={content => <>
        <InlineError error={write.error} />
        <ErrorBanner error={error} retrying={rows === null} onRetry={() => setRetry(n => n + 1)} />
        {content}
      </>}
    >
      <BusinessRegistrationSection title="合并信息">
        <Alert type="warning" showIcon message={`仅可选择同类型的正常合作方。「${source.display_name}」的订单和押金关联将转入目标档案，重复角色会去重。来源档案只读，合并无法撤销。`} />
        <Form.Item name="target_counterparty_id" label="目标合作方" rules={[{ required: true, message: "请选择目标合作方" }]}>
          <Select showSearch filterOption={false} loading={rows === null} onSearch={setKeyword}
            placeholder="搜索编号或名称"
            options={rows?.map(row => ({ value: row.id, label: `${row.counterparty_no} ${row.display_name}` }))} />
        </Form.Item>
        <Form.Item name="reason" label="合并原因" rules={[{ required: true, whitespace: true, message: "请填写合并原因" }]}>
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
      </BusinessRegistrationSection>
    </BusinessRegistrationModal>
  );
}
