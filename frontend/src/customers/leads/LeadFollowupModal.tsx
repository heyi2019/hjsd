import { StringDateField } from "@/shared/ui/DateField";
import { LeadActionSummary } from "./LeadActionSummary";
import { useId } from "react";
import { Form, Input } from "antd";
import { CommentOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { leadsApi } from "@/shared/api/leads.api";
import type { Lead } from "@/shared/api/types/customers";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { BusinessRegistrationModal, BusinessRegistrationSection, InlineError, PermissionButton } from "@/shared/ui";

export function LeadFollowupModal({ lead, scheduleOnly = false, onClose, onSaved }: { lead: Lead; scheduleOnly?: boolean; onClose: () => void; onSaved: () => void }) {
  const mobile = useH5Viewport();
  const id = useId();
  const session = useRequestSession(lead.id);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  const submit = <PermissionButton permission="lead.update" type="primary" htmlType="submit" form={id}
    className={mobile ? "h5-form-submit" : undefined} loading={action.pending}>{scheduleOnly ? "保存日期" : "保存跟进"}</PermissionButton>;
  return <BusinessRegistrationModal<{ note: string; next_followup_date?: string | null }> open title={scheduleOnly ? "约日期" : "记跟进"} fieldCount={scheduleOnly ? 1 : 2} h5FormCards
    centered={!mobile} width={mobile || scheduleOnly ? undefined : 600}
    wrapClassName={mobile ? undefined : "lead-action-modal customer-form-modal registration-design"}
    desktopPresentation={{ icon: <CommentOutlined />, addCancel: true }}
    closable={!action.pending} maskClosable={!action.pending} cancelButtonProps={{ disabled: action.pending }}
    onCancel={() => { if (!action.isPending()) onClose(); }} footer={mobile ? null : submit}
    formProps={{ fixedPurpose: "followup", id, disabled: action.pending, initialValues: { next_followup_date: lead.next_followup_date },
      onValuesChange: draft.reset, onFinish: async values => {
        await action.run(async () => {
          const token = session.current();
          const date = values.next_followup_date || null;
          if (scheduleOnly) {
            if (!date) throw new Error("请选择下次跟进日期");
            await leadsApi.schedule(lead.id, date, lead.revision);
          } else await leadsApi.followup(lead.id, { note: values.note.trim(), expected_revision: lead.revision,
            ...(!("next_followup_date" in values) || date === (lead.next_followup_date ?? null) ? {} : { next_followup_date: date }) }, draft.get().key);
          if (session.isCurrent(token)) onSaved();
        });
      } }}
    renderContent={form => <><InlineError error={action.error} />{!mobile && <LeadActionSummary lead={lead} mobile={mobile} />}{form}</>}>
    <BusinessRegistrationSection title={mobile ? lead.lead_no : "跟进安排"} h5Icon={<CommentOutlined />} h5Submit={submit}>
      {!scheduleOnly && <Form.Item label="跟进内容" name="note" className="business-registration-section__field--full"
        rules={[{ required: true, whitespace: true, message: "请输入跟进内容" }]}><Input.TextArea autoFocus rows={mobile ? 3 : 5} maxLength={2000} /></Form.Item>}
      <Form.Item rules={scheduleOnly ? [{ required: true, message: "请选择下次跟进日期" }] : undefined} label="下次跟进日期" name="next_followup_date">
        <StringDateField />
      </Form.Item>
    </BusinessRegistrationSection>
  </BusinessRegistrationModal>;
}
