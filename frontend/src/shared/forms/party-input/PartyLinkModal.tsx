import { H5PartyOption } from "@h5/shared/ui/H5PartyOption";
import { useCallback } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { LinkOutlined } from "@ant-design/icons";
import { customerLabel, counterpartyLabel } from "./partyLabels";
import { Form } from "antd";
import { usePartySelectSearchInput } from "./usePartySelectSearchInput";
import { customersApi } from "../../api/customers.api";
import { counterpartiesApi } from "../../api/counterparties.api";
import { usePartyOptionSearch } from "./usePartyOptionSearch";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useRequestSession } from "../../hooks/useLatestRequest";
import { BusinessRegistrationModal, ErrorBanner, InlineError, PermissionButton, Select } from "../../ui";

type PartyLinkProps = {
  label: "供货方" | "合作方" | "客户";
  permission: "order.link.customer" | "order.link.counterparty" | "deposit.link" | "deposit.link.studio";
  orderNo?: string;
  save: (partyId: number) => Promise<unknown>;
  onSaved: () => Promise<void>;
  onClose: () => void;
};

/** 调用方按业务目标设置 key，切换记录时清空选择和提交状态。 */
export function PartyLinkModal({ label, permission, orderNo, save, onClose, onSaved }: PartyLinkProps) {
  const mobile = useH5Viewport();
  const [form] = Form.useForm<{ party_id: number }>();
  const load = useCallback(async (keyword: string) => {
    if (label === "客户") {
      const rows = await (mobile ? customersApi.options(keyword, false, true) : customersApi.options(keyword));
      return rows.map(row => ({
        value: row.id, label: customerLabel(row), name: row.display_name, number: row.customer_no, contactHint: row.contact_hint,
      }));
    }
    const rows = await (mobile ? counterpartiesApi.options(undefined, keyword, false, true) : counterpartiesApi.options(undefined, keyword));
    if (!Array.isArray(rows)) throw new Error("合作方列表不可用，请重新加载");
    return rows.map(row => ({
      value: row.id, label: counterpartyLabel(row), name: row.display_name, number: row.counterparty_no, contactHint: row.contact_hint,
    }));
  }, [label, mobile]);
  const options = usePartyOptionSearch(load);
  const { rows, loading, error, retry } = options;
  const { selectSearch } = usePartySelectSearchInput(options.search);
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
      <Select showSearch placeholder={mobile ? undefined : `搜索并选择${label}`} filterOption={false} loading={loading} disabled={write.pending} {...selectSearch}
        options={rows} optionRender={mobile ? ({ data }) => <H5PartyOption
          name={data.name} number={data.number} contactHint={data.contactHint} /> : undefined} />
    </Form.Item>;
  return <BusinessRegistrationModal wrapClassName="registration-design compact-party-link" {...modal} size="compact" title={title} fieldCount={1}
    h5Sheet="adaptive" h5Card h5Create footer={mobile ? null : undefined}
    desktopPresentation={{ icon: <LinkOutlined aria-hidden /> }} formProps={{ form }}
    renderContent={(content) => <>{notices}{content}</>}>
    {field}
    {mobile && <PermissionButton permission={permission} block type="primary" loading={write.pending} onClick={modal.onOk}>
      {modal.okText}
    </PermissionButton>}
  </BusinessRegistrationModal>;
}
