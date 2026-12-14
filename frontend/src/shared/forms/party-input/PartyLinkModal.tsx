import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { LinkOutlined } from "@ant-design/icons";
import { customerLabel, counterpartyLabel } from "./partyLabels";
import { Form, Modal } from "antd";
import { useRef, useState } from "react";
import { customersApi, counterpartiesApi } from "../../api/customers.api";
import { usePartyOptionSearch } from "./usePartyOptionSearch";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useRequestSession } from "../../hooks/useLatestRequest";
import { BusinessRegistrationModal, ErrorBanner, InlineError, Select } from "../../ui";

async function findCustomers(keyword: string) {
  const rows = await customersApi.options(keyword);
  return rows.map((row) => ({ value: row.id, label: customerLabel(row) }));
}

async function findCounterparties(keyword: string) {
  const rows = await counterpartiesApi.options(undefined, keyword);
  if (!Array.isArray(rows)) throw new Error("合作方列表不可用，请重新加载");
  return rows.map((row) => ({ value: row.id, label: counterpartyLabel(row) }));
}

type PartyLinkProps = {
  label: "供货方" | "合作方" | "客户";
  orderNo?: string;
  save: (partyId: number) => Promise<unknown>;
  onSaved: () => Promise<void>;
  onClose: () => void;
};

/** 调用方按业务目标设置 key，切换记录时清空选择和提交状态。 */
export function PartyLinkModal({ label, orderNo, save, onClose, onSaved }: PartyLinkProps) {
  const mobile = useH5Viewport();
  const [form] = Form.useForm<{ party_id: number }>();
  const [query, setQuery] = useState("");
  const options = usePartyOptionSearch(label === "客户" ? findCustomers : findCounterparties);
  const { rows, loading, error, retry } = options;
  const dropdownOpen = useRef(false);
  const session = useRequestSession(label);
  const write = useAsyncAction();
  const submit = () => write.run(async () => {
    const token = session.current();
    const values = await form.validateFields().catch(() => null);
    if (!values || !session.isCurrent(token)) return;
    await save(values.party_id);
    if (!session.isCurrent(token)) return;
    await onSaved();
    if (session.isCurrent(token)) onClose();
  });

  const title = `补关联${label}${orderNo ? " · " + orderNo : ""}`;
  const modal = {
    open: true, okText: "确认关联", cancelText: "取消",
    onCancel: () => { if (!write.isPending()) onClose(); }, onOk: () => void submit(),
    confirmLoading: write.pending, closable: !write.pending, maskClosable: !write.pending,
  };
  const notices = <>
    <InlineError error={write.error} />
    <ErrorBanner error={error} onRetry={retry} retrying={loading} />
  </>;
  const field = <Form.Item name="party_id" label={label} rules={[{ required: true, message: `请选择${label}` }]}>
      <Select showSearch placeholder={mobile ? undefined : `搜索并选择${label}`} filterOption={false} loading={loading} disabled={write.pending} searchValue={query}
        onOpenChange={(open) => { dropdownOpen.current = open; }}
        // 单选框关闭时会触发空搜索，不能覆盖失败的关键词和重试入口。
        onSearch={(keyword) => { if (keyword || dropdownOpen.current) { setQuery(keyword); options.search(keyword); } }}
        onSelect={() => setQuery("")}
        options={rows} />
    </Form.Item>;
  if (mobile) return <Modal {...modal} title={<OverlayTitle icon={<LinkOutlined />}>{title}</OverlayTitle>}>
    {notices}<Form form={form} layout="vertical">{field}</Form>
  </Modal>;
  return <BusinessRegistrationModal {...modal} size="compact" title={title} fieldCount={1}
    desktopPresentation={{ icon: <LinkOutlined aria-hidden /> }} formProps={{ form }}
    renderContent={(content) => <>{notices}{content}</>}>
    {field}
  </BusinessRegistrationModal>;
}
