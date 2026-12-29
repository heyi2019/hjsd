import { Form } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect } from "react";
import { profitAllocationApi } from "../../../../shared/api/profitAllocation.api";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { BusinessRegistrationForm, DateField, dateValueFromEvent, dateValueProps, ErrorBanner, HelpHint, PermissionButton } from "../../../../shared/ui";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { useSession } from "../../../../shared/state/session";

export function ProfitStartDateSettings() {
  const editable = useSession().can("policy.start-date");
  const [form] = Form.useForm<{ startDate: string }>();
  const load = useCallback(() => profitAllocationApi.startDate(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const write = useAsyncAction();
  const needsReload = write.error?.code === "VERSION_CONFLICT";
  useEffect(() => { if (data) form.setFieldsValue({ startDate: data.start_date ?? "" }); }, [data, form]);
  const save = ({ startDate }: { startDate?: string }) => write.run(async () => {
    if (!editable || !data || loading || error || needsReload) return;
    await profitAllocationApi.updateStartDate(startDate || null, data.start_date);
    appMessage.success("分润起算日期已保存");
    await reload();
  });
  return <section className="company-profit-settings__start-date">
    <ErrorBanner error={write.error ?? error} onRetry={() => { write.clearError(); void reload(); }} retrying={loading} />
    <BusinessRegistrationForm fixedPurpose="configuration" form={form} layout="inline" onFinish={save} disabled={!editable || loading || write.pending || Boolean(error) || needsReload}>
      <span><HelpHint label="分润起算日期" text={<label htmlFor="startDate">分润起算日期</label>}>售出订单按有效售出日期判断，最终取消且净利润非零的订单按取消日期判断。起算日之前的订单无需配置分润，仍可手动分润。</HelpHint></span>
      <Form.Item name="startDate" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}><DateField aria-describedby="profit-start-date-note" onBlur={(event) => {
        if (!(event.currentTarget instanceof HTMLInputElement)) return;
        const value = event.currentTarget.value.trim();
        if (!value) form.setFieldValue("startDate", undefined);
        else if (dayjs(value).isValid() && dayjs(value).format("YYYY-MM-DD") === value) form.setFieldValue("startDate", value);
      }} /></Form.Item>
      <PermissionButton permission="policy.start-date" type="primary" htmlType="submit" loading={write.pending} disabled={!data || loading || Boolean(error) || needsReload}>保存起算日期</PermissionButton>
    </BusinessRegistrationForm>
    <div id="profit-start-date-note" className="company-profit-settings__date-note">留空时，历史订单也会检查分润配置。</div>
  </section>;
}
