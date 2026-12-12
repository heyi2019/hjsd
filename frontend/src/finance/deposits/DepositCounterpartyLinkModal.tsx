import { Form, Modal } from "antd";
import { useEffect, useRef, useState } from "react";
import { counterpartiesApi } from "../../shared/api/customers.api";
import { depositsApi } from "../../shared/api/deposits.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { ErrorBanner, InlineError, Select } from "../../shared/ui";
import { normalizeError, type NormalizedError } from "../../shared/api/client";

export function DepositCounterpartyLinkModal({ depositId, onClose, onSaved }: { depositId: number; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form] = Form.useForm();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof counterpartiesApi.options>>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [query, setQuery] = useState("");
  const dropdownOpen = useRef(false);
  const request = useRequestSession(depositId);
  const write = useAsyncAction();
  const search = async (keyword: string) => {
    const token = request.start();
    setQuery(keyword);
    setRows([]);
    setLoading(true);
    setError(null);
    try {
      const result = await counterpartiesApi.options(undefined, keyword);
      if (!Array.isArray(result)) throw new Error("合作方列表不可用，请重新加载");
      if (request.isCurrent(token)) setRows(result);
    } catch (err) {
      if (request.isCurrent(token)) setError(normalizeError(err));
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  };
  useEffect(() => { void search(""); return request.invalidate; }, [request]);
  const submit = async () => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const token = request.current();
    await write.run(async () => {
      await depositsApi.linkCounterparty(depositId, values.counterparty_id);
      if (!request.isCurrent(token)) return;
      await onSaved();
      if (!request.isCurrent(token)) return;
      onClose();
    });
  };
  return <Modal open title="补关联合作方" okText="确认关联" cancelText="取消" onCancel={() => { if (!write.isPending()) onClose(); }} onOk={() => void submit()} confirmLoading={write.pending} closable={!write.pending} maskClosable={!write.pending}>
    <InlineError error={write.error} />
    <ErrorBanner error={error} onRetry={() => void search(query)} retrying={loading} />
    <Form form={form} layout="vertical"><Form.Item name="counterparty_id" label="合作方" rules={[{ required: true, message: "请选择合作方" }]}>
      <Select showSearch filterOption={false} loading={loading} disabled={write.pending} searchValue={query}
        onOpenChange={(open) => { dropdownOpen.current = open; }}
        // 单选框关闭时会触发空搜索，不能覆盖失败的关键词和重试入口。
        onSearch={(keyword) => { if (keyword || dropdownOpen.current) void search(keyword); }}
        onSelect={() => setQuery("")}
        options={rows.map((row) => ({ value: row.id, label: `${row.counterparty_no} · ${row.display_name}` }))} />
    </Form.Item></Form>
  </Modal>;
}
