import { MergeOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form, Input } from "antd";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { customersApi } from "../../shared/api/customers.api";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import type { Customer } from "../../shared/api/types/customers";
import type { CustomerOption } from "../../shared/api/customers.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ErrorBanner, InlineError, PermissionButton, Select } from "../../shared/ui";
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
  const formId = useId();
  const [mergeForm] = Form.useForm();
  const [candidates, setCandidates] = useState<CustomerOption[] | null>(null);
  const [candidateError, setCandidateError] = useState<NormalizedError | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const lastSearch = useRef("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useLatestRequest();
  const searchCandidates = useCallback(async (keyword: string) => {
    const token = request.start();
    lastSearch.current = keyword;
    setCandidateLoading(true);
    try {
      const results = await customersApi.options(keyword);
      if (request.isCurrent(token)) {
        if (!Array.isArray(results)) throw new Error("客户选项数据不完整，请重新加载");
        setCandidates(results);
        setCandidateError(null);
      }
    } catch (err) {
      if (request.isCurrent(token)) {
        setCandidateError(normalizeError(err));
        setCandidates([]);
      }
    } finally {
      if (request.isCurrent(token)) setCandidateLoading(false);
    }
  }, [request]);

  useEffect(() => {
    if (!mergeTarget) return;
    mergeForm.resetFields();
    setCandidates(null);
    setCandidateError(null);
    setCandidateLoading(false);
    void searchCandidates("");
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      request.invalidate();
    };
  }, [mergeTarget, mergeForm, request, searchCandidates]);

  const cancel = () => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    request.invalidate();
    write.clearError();
    setCandidates(null);
    setCandidateError(null);
    mergeForm.resetFields();
    onCancel();
  };
  const scheduleSearch = (keyword: string) => {
    request.invalidate();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setCandidates([]);
    setCandidateError(null);
    setCandidateLoading(true);
    searchTimer.current = setTimeout(() => void searchCandidates(keyword), 300);
  };
  const submit = async (values: Record<string, unknown>) => {
    if (!mergeTarget) return;
    await write.run(async () => {
      await customersApi.merge(mergeTarget.id, Number(values.target_customer_id), values.reason as string);
      appMessage.success("来源客户已合并，关联关系已迁移");
      cancel();
      await onMerged();
    });
  };
  const mergeActions = (
    <CompactActions cancelDisabled={write.pending}>
      <PermissionButton permission="customer.merge" type="primary" danger htmlType="submit" form={formId} loading={write.pending}>
        确认合并
      </PermissionButton>
    </CompactActions>
  );
  return (
      <BusinessRegistrationModal
        h5Card
        desktopPresentation={{ icon: <MergeOutlined aria-hidden /> }}
        fieldCount={mobile ? undefined : 2}
        wrapClassName="customer-form-modal customer-merge-modal"
        title={mergeTarget ? `合并客户 · ${mergeTarget.customer_no}` : "合并客户"}
        open={Boolean(mergeTarget)}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={() => { if (!write.isPending()) cancel(); }}
        footer={mergeActions}
        h5FooterAction={mergeActions}
        formProps={{
          id: formId,
          disabled: write.pending,
          scope: "CUSTOMER",
          form: mergeForm,
          colon: false,
          className: "form-no-colon",
          onFinish: submit,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={write.error} />
            <ErrorBanner error={candidateError} retrying={candidateLoading} onRetry={() => {
              if (searchTimer.current) clearTimeout(searchTimer.current);
              void searchCandidates(lastSearch.current);
            }} />
            {registrationForm}
          </>
        )}
      >
        <BusinessRegistrationSection title="合并信息">
        <Form.Item
          name="target_customer_id"
          label={mobile ? "目标客户" : <>目标客户<span className="customer-merge-requirement">（需为有效客户）</span></>}
          tooltip={mobile ? "需为有效客户" : { title: "需为有效客户", icon: <QuestionCircleOutlined aria-hidden /> }}
          rules={[{ required: true }]}
        >
          <Select
            showSearch
            loading={candidateLoading}
            placeholder="输入客户编号、姓名或联系方式搜索"
            filterOption={false}
            onSearch={scheduleSearch}
            options={(candidates ?? [])
              .filter((row) => row.id !== mergeTarget?.id)
              .map((row) => ({ value: row.id, label: `${row.customer_no} ${row.display_name}` }))}
          />
        </Form.Item>
        <Form.Item name="reason" label="合并原因" rules={[{ required: true }]}>
          <Input.TextArea rows={2} />
        </Form.Item>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
  );
}
