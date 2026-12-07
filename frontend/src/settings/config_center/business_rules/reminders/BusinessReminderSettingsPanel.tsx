import { isFieldActive } from "../../../../shared/forms/configurable-field/rules";
import { FieldConfigScope, useFieldConfig } from "../../../../shared/forms/configurable-field/context";
import { Checkbox, Form, InputNumber, Switch } from "antd";
import { useCallback, useEffect, type ReactNode } from "react";
import { optionSetsApi } from "../../../../shared/api/options.api";
import {
  buildBusinessReminderOptions,
  BUSINESS_REMINDER_CONFIG_CODE,
  DEFAULT_BUSINESS_REMINDER_CONFIG,
  parseBusinessReminderConfig,
  profitReminderOptions,
  latestOptions,
  type ReminderGroup,
  type BusinessReminderConfig,
} from "./businessReminderConfig";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { BusinessRegistrationForm, DateField, dateValueFromEvent, dateValueProps, ErrorBanner, PermissionButton, PermissionGate } from "../../../../shared/ui";
import "./BusinessReminderSettingsPanel.css";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";

function LatestSwitches({ form, group, label }: { form: ReturnType<typeof Form.useForm<BusinessReminderConfig>>[0]; group: ReminderGroup; label: string }) {
  return <Form.Item shouldUpdate noStyle>{() => <span className="reminder-controls">{latestOptions.map(({ value, label: optionLabel }) => {
    const current = form.getFieldValue(["latest", group]) ?? [];
    return <span key={value} className="reminder-control">
      {optionLabel}<Switch aria-label={label + optionLabel} checked={current.includes(value)} checkedChildren="开启" unCheckedChildren="关闭"
        onChange={(checked) => form.setFieldValue(["latest", group], checked ? [...current, value] : current.filter((item: string) => item !== value))} />
    </span>;
  })}</span>}</Form.Item>;
}

function ReminderRow({ group, label, field, children }: {
  group: ReminderGroup; label: string; field: keyof BusinessReminderConfig; children: ReactNode;
}) {
  const config = useFieldConfig();
  const form = Form.useFormInstance<BusinessReminderConfig>();
  if (!isFieldActive(config, field)) return null;
  return <Form.Item label={label} htmlFor={field} tooltip={group === "inventory" ? "在库天数超过设置值时提醒" : undefined}>
    <div className="reminder-row-primary">{children}</div>
    {group !== "profit_pending" && <LatestSwitches form={form} group={group} label={label} />}
  </Form.Item>;
}

export function BusinessReminderSettingsPanel() {
  const [form] = Form.useForm<BusinessReminderConfig>();
  const write = useAsyncAction();

  const load = useCallback(async () => {
    const config = await optionSetsApi.get(BUSINESS_REMINDER_CONFIG_CODE);
    return { values: parseBusinessReminderConfig(config?.options), options: config.options ?? [] };
  }, []);
  const handleLoadError = useCallback(() => {
    form.setFieldsValue(DEFAULT_BUSINESS_REMINDER_CONFIG);
  }, [form]);
  const { data: loadedConfig, loading, error: loadError, reload } = useSettingsResource(load, { onError: handleLoadError });
  const error = write.error ?? loadError;

  useEffect(() => {
    if (loadedConfig) form.setFieldsValue(loadedConfig.values);
  }, [form, loadedConfig]);

  const reloadSection = useCallback(async () => {
    write.clearError();
    await reload();
  }, [reload, write.clearError]);

  const save = async (values: BusinessReminderConfig) => {
    if (!loadedConfig || loading || loadError) return;
    await write.run(async () => {
      await optionSetsApi.update(BUSINESS_REMINDER_CONFIG_CODE, {
        options: buildBusinessReminderOptions({ ...DEFAULT_BUSINESS_REMINDER_CONFIG, ...loadedConfig.values, ...values,
          latest: { ...loadedConfig.values.latest, ...form.getFieldValue("latest") } }),
        expected_options: loadedConfig.options,
      });
      appMessage.success("业务提醒配置已保存");
      await reload();
    });
  };

  return (
    <section className="business-reminder-settings">
      <ErrorBanner error={error} onRetry={() => void reloadSection()} retrying={loading} />
      <BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelWrap
        labelCol={{ flex: "90px" }}
        wrapperCol={{ flex: "auto" }} form={form} onFinish={save} initialValues={DEFAULT_BUSINESS_REMINDER_CONFIG} disabled={loading || write.pending || Boolean(error)}>
        <PermissionGate permission="option-set.manage">
          <Form.Item name="profitStartDate" label="分润起算日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent} extra="按订单售出日期判断；此前订单无需配置分润，留空表示不限。">
            <DateField />
          </Form.Item>
          <FieldConfigScope scope="SYSREMIND" active={true}>
            <ReminderRow group="profit_pending" label="分润提醒" field="profitNotificationsEnabled">
              <Form.Item name="profitNotificationsEnabled" noStyle>
                <Checkbox.Group options={[...profitReminderOptions]} className="reminder-hidden-group" />
              </Form.Item>
              {profitReminderOptions.map((option, index) => {
                const group = (["profit_pending", "profit_allocated", "profit_modified"] as const)[index];
                return <div key={option.value} className="reminder-profit-row">
                  <Form.Item shouldUpdate noStyle>{() => <span className="reminder-control reminder-control--primary">{option.label} <Switch aria-label={option.label + "提醒"} checked={form.getFieldValue("profitNotificationsEnabled")?.includes(option.value)}
                    checkedChildren="开启" unCheckedChildren="关闭" onChange={(checked) => {
                      const current = form.getFieldValue("profitNotificationsEnabled") ?? [];
                      form.setFieldValue("profitNotificationsEnabled", checked ? [...current, option.value] : current.filter((value: string) => value !== option.value));
                    }} /></span>}</Form.Item>
                  <LatestSwitches form={form} group={group} label={option.label} />
                </div>;
              })}
            </ReminderRow>
            <ReminderRow group="inventory" label="库存提醒" field="inventoryAgingDays">
              <Form.Item name="inventoryAgingDays" noStyle rules={[{ required: true, message: "请输入提醒天数" }]}>
                <InputNumber min={1} max={365} precision={0} suffix="天" />
              </Form.Item>
            </ReminderRow>
            <ReminderRow group="overdue" label="逾期提醒" field="overdueInstallmentsEnabled">
              <Form.Item name="overdueInstallmentsEnabled" noStyle valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </ReminderRow>
            <PermissionButton permission="option-set.manage" type="primary" htmlType="submit" loading={write.pending}>保存配置</PermissionButton>
          </FieldConfigScope>
        </PermissionGate>
      </BusinessRegistrationForm>
    </section>
  );
}
