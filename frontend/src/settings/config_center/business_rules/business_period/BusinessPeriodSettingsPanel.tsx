import { useConfigDraft } from "../../useConfigDraft";
import { ConfirmDialog as DraftDialog } from "@/shared/ui/modals/ConfirmDialog";
import { CalendarOutlined } from "@ant-design/icons";
import { Card, Form, InputNumber, Space } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
import { currentReportPeriod } from "../../../../shared/lib/reportPeriod";
import { parseBusinessPeriodOptions } from "../../../../shared/lib/businessPeriodConfig";
import { optionSetsApi } from "../../../../shared/api/options.api";
import { announceBusinessPeriodChange, BUSINESS_PERIOD_CODE } from "../../../../shared/state/businessPeriod";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { BusinessRegistrationForm, ErrorBanner, HelpHint, PermissionButton, PermissionGate } from "../../../../shared/ui";
import { appMessage } from "../../../../shared/ui/appFeedback";
import "./BusinessPeriodSettingsPanel.css";

export function BusinessPeriodSettingsPanel() {
  const [form] = Form.useForm<{ start_day: number }>();
  const draft = useConfigDraft("当期设置");
  const [editing, setEditing] = useState(false);
  const startDay = Form.useWatch("start_day", form);
  const write = useAsyncAction();
  const load = useCallback(async () => {
    const config = await optionSetsApi.get(BUSINESS_PERIOD_CODE);
    const start = parseBusinessPeriodOptions(config?.options);
    return { start, options: config.options ?? [] };
  }, []);
  const { data, loading, error: loadError, reload } = useSettingsResource(load);
  const editor = useRef<HTMLElement>(null);
  const mobile = useH5Viewport();
  const { triggerId } = useInlineEditorFocus(mobile, editing ? "period" : null, loading || write.pending, editor);
  const error = write.error ?? loadError;
  const needsReload = write.error?.code === "VERSION_CONFLICT";
  const preview = Number.isInteger(startDay) && startDay >= 1 && startDay <= 31 ? currentReportPeriod(undefined, startDay) : null;
  useEffect(() => { if (data != null) form.setFieldsValue({ start_day: data.start }); }, [data, form]);
  const save = async ({ start_day }: { start_day: number }) => {
    if (!editing || !data || loading || loadError || needsReload) return;
    await write.run(async () => {
      await optionSetsApi.update(BUSINESS_PERIOD_CODE, { options: [{ value: "start_day", label: String(start_day) }], expected_options: data.options });
      announceBusinessPeriodChange(start_day);
      appMessage.success("当期设置已保存");
      draft.clear();
      await reload();
      setEditing(false);
    });
  };
  return <Card className="glass ui-list-card--summary ui-card-heading-gap-14" title={mobile ? undefined : <h3 className="ui-card-heading">已配置当期设置</h3>} extra={!editing && <PermissionButton permission="option-set.manage" id={triggerId("period")} type="primary" disabled={loading || !data || Boolean(error)} onClick={() => setEditing(true)}>编辑</PermissionButton>}><section ref={editor} className="business-period-settings">
    <DraftDialog {...draft.confirm} title="放弃未保存的当期设置？" description="当前起始日尚未保存。" danger okText="放弃修改" cancelText="继续编辑" />
    <ErrorBanner error={error} onRetry={() => draft.proceed(() => { write.clearError(); void reload(); })} retrying={loading} />
    <div className="business-period-settings__intro">
      <span className="business-period-settings__icon" aria-hidden="true"><CalendarOutlined /></span>
      <div>
        <div className="business-period-settings__heading"><HelpHint label="统一业务周期" text="统一业务周期">设置一次，每月自动沿用，工作台与经营中心共用。</HelpHint></div>
      </div>
    </div>
    <PermissionGate permission="option-set.manage">
      <FieldConfigScope scope="SYSPERIOD" active>
        <BusinessRegistrationForm className="business-period-settings__form" form={form} layout="vertical" labelCol={{}} wrapperCol={{}} onValuesChange={(_, values) => draft.setDirty(values.start_day !== data?.start)} onFinish={save} disabled={!editing || loading || write.pending || Boolean(loadError) || needsReload}>
          <div className="business-period-settings__content">
            <div className="business-period-settings__field">
              <CfgItem alwaysActive name="start_day" label="每月起始日" labelHelp="当月没有对应日期时，从当月最后一天开始。" rules={[
                { required: true, message: "请输入每月起始日" },
                { validator: (_, value) => Number.isInteger(value) && value >= 1 && value <= 31 ? Promise.resolve() : Promise.reject(new Error("请输入 1 至 31 的整数")) },
              ]}>
                <InputNumber min={1} max={31} precision={0} suffix="日" />
              </CfgItem>
              <p>可设置 1 至 31 日。{editing && draft.dirty && data && <span>当前已保存：每月 {data.start} 日。</span>}</p>
            </div>
            <div className="business-period-settings__preview" aria-live="polite">
              <span>周期预览</span>
              {preview ? <><strong>{`每月 ${startDay} 日开始`}</strong><p>本期：{preview.from} 至 {preview.to}</p></> : <p>输入有效起始日后查看周期</p>}
            </div>
          </div>
          {editing && <Space className="business-period-settings__actions">
            <PermissionButton permission="option-set.manage" type="primary" htmlType="submit" loading={write.pending}>保存当期设置</PermissionButton>
            <PermissionButton permission="option-set.manage" disabled={write.pending} onClick={() => { form.setFieldsValue({ start_day: data!.start }); draft.clear(); write.clearError(); setEditing(false); }}>取消</PermissionButton>
          </Space>}
        </BusinessRegistrationForm>
      </FieldConfigScope>
    </PermissionGate>
  </section></Card>;
}
