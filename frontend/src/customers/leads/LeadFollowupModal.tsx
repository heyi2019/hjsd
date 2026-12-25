import { useId } from "react";
import { Form, Input } from "antd";
import { CommentOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { FieldConfigScope } from "@/shared/forms/configurable-field/context";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { leadsApi } from "@/shared/api/customers.api";
import type { Lead } from "@/shared/api/types/customers";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { BusinessRegistrationModal, BusinessRegistrationSection, InlineError, PermissionButton } from "@/shared/ui";

export function LeadFollowupModal({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => void }) {
  const mobile = useH5Viewport();
  const id = useId();
  const session = useRequestSession(lead.id);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  const submit = <PermissionButton permission="lead.update" type="primary" htmlType="submit" form={id}
    className={mobile ? "h5-form-submit" : undefined} loading={action.pending}>保存跟进</PermissionButton>;
  return <BusinessRegistrationModal<{ note: string; next_followup_date?: string | null }> open title="记跟进" fieldCount={2} h5FormCards h5Sheet="adaptive"
    desktopPresentation={{ icon: <CommentOutlined />, addCancel: true }}
    closable={!action.pending} maskClosable={!action.pending} cancelButtonProps={{ disabled: action.pending }}
    onCancel={() => { if (!action.isPending()) onClose(); }} footer={mobile ? null : submit}
    formProps={{ id, disabled: action.pending, initialValues: { next_followup_date: lead.next_followup_date },
      onValuesChange: draft.reset, onFinish: async values => {
        await action.run(async () => {
          const token = session.current();
          const date = values.next_followup_date || null;
          await leadsApi.followup(lead.id, { note: values.note.trim(), expected_revision: lead.revision,
            ...(!("next_followup_date" in values) || date === (lead.next_followup_date ?? null) ? {} : { next_followup_date: date }) }, draft.get().key);
          if (session.isCurrent(token)) onSaved();
        });
      } }}
    renderContent={form => <><InlineError error={action.error} /><FieldConfigScope active scope="LEAD">{form}</FieldConfigScope></>}>
    <BusinessRegistrationSection title={lead.lead_no} h5Icon={<CommentOutlined />} h5Submit={submit}>
      <Form.Item label="跟进内容" name="note" className="business-registration-section__field--full"
        rules={[{ required: true, whitespace: true, message: "请输入跟进内容" }]}><Input.TextArea autoFocus rows={3} maxLength={2000} /></Form.Item>
      <CfgItem label="下次跟进日期" name="next_followup_date"><Input type="date" /></CfgItem>
    </BusinessRegistrationSection>
  </BusinessRegistrationModal>;
}
