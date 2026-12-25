import { H5PartyOption } from "@h5/shared/ui/H5PartyOption";
import { PartyMergeDialog } from "../shared/PartyMergeDialog";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form, Input } from "antd";
import { useCallback, useEffect } from "react";
import { customersApi } from "../../shared/api/customers.api";
import type { Customer } from "../../shared/api/types/customers";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { usePartySelectSearchInput } from "../../shared/forms/party-input/usePartySelectSearchInput";
import { usePartyOptionSearch } from "../../shared/forms/party-input/usePartyOptionSearch";
import { Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";

export function CustomerMergeModal({
  mergeTarget,
  write,
  onCancel,
  onMerged,
}: {
  mergeTarget: Customer | null;
  write: ReturnType<typeof useAsyncAction>;
  onCancel: () => void;
  onMerged: () => Promise<void>;
}) {
  const mobile = useH5Viewport();
  const findMergeCustomers = useCallback((keyword: string) => customersApi.options(keyword, false, true), []);
  const [mergeForm] = Form.useForm();
  const selected = Form.useWatch("target_customer_id", mergeForm) as { value: number; label: string } | undefined;
  const session = useRequestSession(mergeTarget?.id ?? null);
  const { rows, error, loading, search, retry } = usePartyOptionSearch(findMergeCustomers, Boolean(mergeTarget), "客户选项数据不完整，请重新加载");
  const { selectSearch, resetSearchInput } = usePartySelectSearchInput(search);
  useEffect(() => {
    mergeForm.resetFields();
    if (!mergeTarget) {
      resetSearchInput();
      search("");
    }
  }, [mergeTarget, mergeForm, resetSearchInput, search]);

  const cancel = () => {
    write.clearError();
    mergeForm.resetFields();
    onCancel();
  };
  const submit = async (values: Record<string, unknown>) => {
    if (!mergeTarget) return;
    await write.run(async () => {
      const token = session.start();
      await customersApi.merge(mergeTarget.id, (values.target_customer_id as { value: number }).value, values.reason as string);
      if (!session.isCurrent(token)) return;
      appMessage.success("来源客户已合并，关联关系已迁移");
      cancel();
      await onMerged();
    });
  };
  return <PartyMergeDialog
    sourceSummary={mergeTarget ? { number: mergeTarget.customer_no, name: mergeTarget.display_name } : undefined}
    title={mergeTarget ? `合并客户 · ${mergeTarget.customer_no}` : "合并客户"}
    scope="CUSTOMER" permission="customer.merge" open={Boolean(mergeTarget)}
    form={mergeForm} formClassName="form-no-colon" write={write} candidates={{ error, loading, retry }}
    onCancel={cancel} onFinish={submit}
  >
    <Form.Item
      name="target_customer_id"
      label={mobile ? "目标客户" : <>目标客户<span className="customer-merge-requirement">（需为有效客户）</span></>}
      tooltip={mobile ? "需为有效客户" : { title: "需为有效客户", icon: <QuestionCircleOutlined aria-hidden /> }}
      rules={[{ required: true }]}
    >
      <Select
        labelInValue showSearch
        loading={loading}
        placeholder="输入客户编号、姓名或联系方式搜索"
        filterOption={false}
        {...selectSearch}
        optionRender={({ data }) => mobile ? <H5PartyOption name={data.row.display_name}
          number={data.row.customer_no} contactHint={data.row.contact_hint} /> : [data.label, data.row.contact_hint].filter(Boolean).join(" · ")}
        options={rows
          .filter((row) => row.id !== mergeTarget?.id)
          .map((row) => ({ value: row.id, label: `${row.customer_no} ${row.display_name}`, row }))}
      />
    </Form.Item>
    <Form.Item name="reason" label="合并原因" rules={[{ required: true }]}>
      <Input.TextArea rows={2} />
    </Form.Item>
    {selected && mergeTarget && <p role="status">将 {mergeTarget.customer_no} {mergeTarget.display_name} 并入 {selected.label}，保留 {selected.label}。</p>}
  </PartyMergeDialog>;
}
