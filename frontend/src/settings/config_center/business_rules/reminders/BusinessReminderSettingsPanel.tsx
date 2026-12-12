import { isFieldActive, resolveRules, useConditionValues } from "../../../../shared/forms/configurable-field/rules";
import { FieldConfigScope, useFieldConfig } from "../../../../shared/forms/configurable-field/context";
import { Card, Checkbox, Form, InputNumber, Space, Switch } from "antd";
import { useCallback, useEffect, useState, type ReactNode } from "react";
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
import { BusinessRegistrationForm, ErrorBanner, PermissionButton, PermissionGate } from "../../../../shared/ui";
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
  return <Form.Item className={group === "profit_pending" ? undefined : "reminder-inline-row"} label={label} htmlFor={field} tooltip={group === "inventory" ? "在库天数超过设置值时提醒" : undefined}>
    <div className="reminder-row-primary">{children}</div>
    {group !== "profit_pending" && <LatestSwitches form={form} group={group} label={label} />}
  </Form.Item>;
}

function InventoryDaysInput() {
  const config = useFieldConfig();
  const values = useConditionValues(config, "inventoryAgingDays");
  return <Form.Item name="inventoryAgingDays" noStyle rules={resolveRules(config, "inventoryAgingDays", [{ required: true, message: "请输入提醒天数" }], values)}>
    <InputNumber aria-label="库存提醒天数" min={1} max={365} precision={0} suffix="天" />
  </Form.Item>;
}

export function BusinessReminderSettingsPanel() {
  const [form] = Form.useForm<BusinessReminderConfig>();
  const [editing, setEditing] = useState(false);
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
  const needsReload = Boolean(loadError) || write.error?.code === "VERSION_CONFLICT";

  useEffect(() => {
    if (loadedConfig) form.setFieldsValue(loadedConfig.values);
  }, [form, loadedConfig]);

  const reloadSection = useCallback(async () => {
    write.clearError();
    await reload();
  }, [reload, write.clearError]);

  const save = async (values: BusinessReminderConfig) => {
    if (!editing || !loadedConfig || loading || needsReload) return;
    await write.run(async () => {
      await optionSetsApi.update(BUSINESS_REMINDER_CONFIG_CODE, {
        options: buildBusinessReminderOptions({ ...DEFAULT_BUSINESS_REMINDER_CONFIG, ...loadedConfig.values, ...values,
          latest: { ...loadedConfig.values.latest, ...form.getFieldValue("latest") } }),
        expected_options: loadedConfig.options,
      });
      appMessage.success("业务提醒配置已保存");
      await reload();
      setEditing(false);
    });
  };

  return (
    <Card className="glass business-reminder-settings" title={<h3 className="ui-card-heading">已配置业务提醒</h3>} extra={!editing && <PermissionButton permission="option-set.manage" type="primary" disabled={loading || !loadedConfig || Boolean(error)} onClick={() => setEditing(true)}>编辑</PermissionButton>}>
      <ErrorBanner error={error} onRetry={needsReload ? reloadSection : undefined} retrying={loading} />
      <BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelWrap
        labelCol={{ flex: "90px" }}
        wrapperCol={{ flex: "auto" }} form={form} onFinish={save} initialValues={DEFAULT_BUSINESS_REMINDER_CONFIG} disabled={!editing || loading || write.pending || needsReload}>
        <PermissionGate permission="option-set.manage">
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
              <InventoryDaysInput />
            </ReminderRow>
            <Form.Item label="库存预警" tooltip="按当前在库天数显示绿色、黄色或红色；与库存提醒天数分别设置。">
              <Space wrap>
                <span>绿色至</span>
                <Form.Item name="inventoryAgeGreenMax" noStyle rules={[{ required: true, type: "number", min: 0, max: 36499, message: "请输入 0 至 36499 的整数" }]}>
                  <InputNumber aria-label="绿色上限天数" min={0} max={36499} precision={0} suffix="天" />
                </Form.Item>
                <span>黄色至</span>
                <Form.Item name="inventoryAgeYellowMax" dependencies={["inventoryAgeGreenMax"]} noStyle rules={[
                  { required: true, type: "number", min: 1, max: 36500, message: "请输入 1 至 36500 的整数" },
                  ({ getFieldValue }) => ({ validator: (_, value) => value > getFieldValue("inventoryAgeGreenMax") ? Promise.resolve() : Promise.reject(new Error("黄色上限须大于绿色上限")) }),
                ]}>
                  <InputNumber aria-label="黄色上限天数" min={1} max={36500} precision={0} suffix="天" />
                </Form.Item>
                <span>超过黄色上限显示红色</span>
              </Space>
            </Form.Item>
            <ReminderRow group="overdue" label="逾期提醒" field="overdueInstallmentsEnabled">
              <Form.Item name="overdueInstallmentsEnabled" noStyle valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </ReminderRow>
            {editing && <Space><PermissionButton permission="option-set.manage" type="primary" htmlType="submit" loading={write.pending}>保存配置</PermissionButton><PermissionButton permission="option-set.manage" disabled={write.pending} onClick={() => { form.setFieldsValue(loadedConfig!.values); write.clearError(); setEditing(false); }}>取消</PermissionButton></Space>}
          </FieldConfigScope>
        </PermissionGate>
      </BusinessRegistrationForm>
    </Card>
  );
}
