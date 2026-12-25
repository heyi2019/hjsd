import { HelpHint } from "@/shared/ui/HelpHint";
import { isFieldActive, resolveRules, useConditionValues } from "../../../../shared/forms/configurable-field/rules";
import { FieldConfigScope, useFieldConfig } from "../../../../shared/forms/configurable-field/context";
import { Card, Checkbox, Form, Input, InputNumber, Space, Switch } from "antd";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { optionSetsApi } from "../../../../shared/api/options.api";
import {
  buildBusinessReminderOptions,
  BUSINESS_REMINDER_CONFIG_CODE,
  DEFAULT_BUSINESS_REMINDER_CONFIG,
  parseBusinessReminderConfig,
  profitReminderOptions,
  latestOptions,
  inventoryOverrides,
  type ReminderGroup,
  type BusinessReminderConfig,
} from "./businessReminderConfig";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { SETTINGS_ITEMS } from "../../../configCatalog";
import { ReminderConfigTools } from "./ReminderConfigTools";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { BusinessRegistrationForm, ErrorBanner, PermissionButton, PermissionGate } from "../../../../shared/ui";
import "./BusinessReminderSettingsPanel.css";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";

function LatestSwitches({ form, group, label }: { form: ReturnType<typeof Form.useForm<BusinessReminderConfig>>[0]; group: ReminderGroup; label: string }) {
  return <Form.Item shouldUpdate noStyle>{() => <span className="reminder-controls">{latestOptions.map(({ value, label: optionLabel }) => {
    const current = form.getFieldValue(["latest", group]) ?? [];
    const inactive = value === "pinned" && !current.includes("visible");
    return <span key={value} className="reminder-control" title={inactive ? "先开启显示在最新消息，原置顶偏好会保留" : undefined}>
      {optionLabel}<Switch aria-label={label + optionLabel} disabled={inactive || undefined}
        checked={!inactive && current.includes(value)} checkedChildren="开启" unCheckedChildren={inactive ? "未显示" : "关闭"}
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
  return <Form.Item className={group === "profit_pending" ? undefined : "reminder-inline-row"} label={group === "inventory" ? <HelpHint label={label} text={label}>在库天数超过设置值时提醒</HelpHint> : label} htmlFor={field}>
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

type ReminderSection = "business-reminders" | "inventory-alerts" | "automation" | "interface-copy" | "audit-display";

export function BusinessReminderSettingsPanel({ section, navigate }: {
  section?: ReminderSection;
  navigate?: (key: string) => void;
} = {}) {
  const [form] = Form.useForm<BusinessReminderConfig>();
  const mobile = useH5Viewport();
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
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editing ? "reminders" : null, loading || write.pending, editor);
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
          profitStartDate: loadedConfig.values.profitStartDate,
          latest: { ...loadedConfig.values.latest, ...form.getFieldValue("latest") } }),
        expected_options: loadedConfig.options,
      });
      appMessage.success("业务提醒配置已保存");
      await reload();
      setEditing(false);
    });
  };

  return (
    <Card className="glass business-reminder-settings" title={<h3 className="ui-card-heading">{mobile ? "共享配置" : !section || section === "business-reminders" ? "已配置业务提醒" : SETTINGS_ITEMS.find(item => item.key === section)?.label}</h3>} extra={!editing && <PermissionButton permission="option-set.reminders" id={triggerId("reminders")} type="primary" disabled={loading || !loadedConfig || Boolean(error)} onClick={() => setEditing(true)}>编辑</PermissionButton>}>
      <ErrorBanner error={error} onRetry={needsReload ? reloadSection : undefined} retrying={loading} />
      {!editing && loadedConfig && !loading && !error && <PermissionGate permission="option-set.reminders">
        <ReminderConfigTools saved={loadedConfig.values} apply={next => {
          form.setFieldsValue(next);
          setEditing(true);
        }} />
      </PermissionGate>}
      <div ref={editor}><BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelWrap
        labelCol={{ flex: "90px" }}
        wrapperCol={{ flex: "auto" }} form={form} onFinish={save}
        onFinishFailed={({ errorFields }) => {
          if (section && errorFields.length) navigate?.(String(errorFields[0].name[0]).startsWith("inventory") ? "inventory-alerts" : "business-reminders");
        }} initialValues={DEFAULT_BUSINESS_REMINDER_CONFIG} disabled={!editing || loading || write.pending || needsReload}>
        <PermissionGate permission="option-set.reminders">
          <FieldConfigScope scope="SYSREMIND" active={true}>
            <div hidden={!!section && section !== "business-reminders"}>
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
            </div>
            <div hidden={!!section && section !== "inventory-alerts"}>
              <ReminderRow group="inventory" label="库存提醒" field="inventoryAgingDays">
                <InventoryDaysInput />
              </ReminderRow>
              <Form.Item label={<><HelpHint label="分业务提醒" text="分业务提醒">留空沿用库存提醒天数。</HelpHint></>} extra="超过指定天数后提醒。两处都留空时不提醒。">
                <Space wrap>
                  {inventoryOverrides.map(({ name, label }) => <Space key={name}>
                    <span>{label}</span>
                    <Form.Item name={name} noStyle rules={[{ type: "integer", min: 1, max: 365, message: label + "提醒天数须为 1 至 365" }]}>
                      <InputNumber aria-label={label + "库存提醒天数"} placeholder="沿用" min={1} max={365} precision={0} suffix="天" />
                    </Form.Item>
                  </Space>)}
                </Space>
              </Form.Item>
              <Form.Item label="库存重复提醒" name="inventoryRepeatDays"
                rules={[{ type: "integer", min: 1, max: 365, message: "间隔须为 1 至 365 天" }]}
                extra="已读满指定天数后，若库存仍超期，下次同步时再次提醒。未读不重发。">
                <InputNumber aria-label="库存重复提醒间隔" placeholder="不重复" min={1} max={365} precision={0} suffix="天" />
              </Form.Item>
              <Form.Item label="库存金额上限" name="inventoryCostLimit"
                extra="当前可见库存的在途成本超过上限时，在工作台提醒有财务查看权限的用户。留空关闭。"
                rules={[{ pattern: /^(?!0+(?:[.]0+)?$)[0-9]{1,16}(?:[.][0-9]{1,2})?$/, message: "请填写正数，最多 16 位整数和 2 位小数" }]}>
                <InputNumber aria-label="库存金额上限" stringMode min="0.01" precision={2} placeholder="不限制" suffix="元" />
              </Form.Item>
              <Form.Item label={<HelpHint label="库存预警" text="库存预警">按当前在库天数显示绿色、黄色或红色；与库存提醒天数分别设置。</HelpHint>}>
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
            </div>
            <div hidden={!!section && section !== "business-reminders"}>
              <ReminderRow group="overdue" label="逾期提醒" field="overdueInstallmentsEnabled">
                <Form.Item name="overdueInstallmentsEnabled" noStyle valuePropName="checked">
                  <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                </Form.Item>
              </ReminderRow>
              <Form.Item label={<HelpHint label="分期到期" text="分期到期">仅提醒未还清的在收期次。填 0 表示到期当天，留空关闭，不影响逾期提醒。</HelpHint>}>
                <Space wrap>
                  <span>提前</span>
                  <Form.Item name="installmentDueDays" noStyle>
                    <InputNumber aria-label="分期提前天数" min={0} max={365} precision={0} placeholder="关闭" suffix="天" />
                  </Form.Item>
                  <LatestSwitches form={form} group="due" label="分期到期" />
                </Space>
              </Form.Item>
              <Form.Item label={<HelpHint label="押金未退" text="押金未退">仅提醒仍有在押余额的记录。两种日期条件分别生效，留空关闭对应条件。</HelpHint>}>
                <Space wrap>
                  <span>预计退回日后满</span>
                  <Form.Item name="depositOverdueDays" noStyle>
                    <InputNumber aria-label="押金逾期天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
                  </Form.Item>
                  <span>无预计日期时，在押满</span>
                  <Form.Item name="depositHoldingDays" noStyle>
                    <InputNumber aria-label="押金占用天数" min={1} max={365} precision={0} placeholder="关闭" suffix="天" />
                  </Form.Item>
                  <LatestSwitches form={form} group="deposit" label="押金未退" />
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "interface-copy"}>
              <Form.Item label="界面文案" extra="留空恢复默认文案。">
                <Space wrap>
                  <Form.Item name="inboxTitle" label="消息标题"><Input aria-label="消息标题" allowClear maxLength={12} placeholder="我的消息" /></Form.Item>
                  <Form.Item name="inboxEmpty" label="消息为空时"><Input aria-label="消息为空时" allowClear maxLength={40} placeholder="暂无消息" /></Form.Item>
                  <Form.Item name="auditTitle" label="审计列表标题"><Input aria-label="审计列表标题" allowClear maxLength={12} placeholder="审计记录" /></Form.Item>
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "audit-display"}>
              <Form.Item label={<><HelpHint label="操作日志" text="操作日志">仅调整审计列表的显示内容，原始记录保持不变。</HelpHint></>}>
                <Space wrap>
                  <Form.Item name="auditActionCode" valuePropName="checked" noStyle><Checkbox>显示动作编码</Checkbox></Form.Item>
                  <Form.Item name="auditEntityCode" valuePropName="checked" noStyle><Checkbox>显示对象类型编码</Checkbox></Form.Item>
                  <Form.Item name="auditAutoCount" valuePropName="checked" noStyle><Checkbox>显示自动已读条数</Checkbox></Form.Item>
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "automation"}>
              <Form.Item label={<><HelpHint label="自动化规则" text="自动化规则">原消息保留，执行结果可在审计记录中查看。</HelpHint></>} extra="工作台同步时，自动将本人仍可见的对应提醒标为已读，包括此前已完成的事项。">
                <Space wrap>
                  <Form.Item name="autoReadInventory" valuePropName="checked" noStyle><Checkbox>库存出库后</Checkbox></Form.Item>
                  <Form.Item name="autoReadInstallment" valuePropName="checked" noStyle><Checkbox>分期当期结清后（含减免）</Checkbox></Form.Item>
                  <Form.Item name="autoReadDeposit" valuePropName="checked" noStyle><Checkbox>押金余额归零后</Checkbox></Form.Item>
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "business-reminders"}>
              <Form.Item label="接收范围" extra="未勾选时，所有有权查看对应记录的人员均可接收。修改只影响新提醒。">
                <Space wrap>
                  <Form.Item name="inventoryOwnerOnly" valuePropName="checked" noStyle><Checkbox>库存仅订单负责人</Checkbox></Form.Item>
                  <Form.Item name="installmentOwnerOnly" valuePropName="checked" noStyle><Checkbox>分期仅订单负责人</Checkbox></Form.Item>
                  <Form.Item name="depositCreatorOnly" valuePropName="checked" noStyle><Checkbox>押金仅登记人</Checkbox></Form.Item>
                </Space>
              </Form.Item>
            </div>
            {editing && <Space><PermissionButton permission="option-set.reminders" type="primary" htmlType="submit" loading={write.pending}>保存配置</PermissionButton><PermissionButton permission="option-set.reminders" disabled={write.pending} onClick={() => { form.setFieldsValue(loadedConfig!.values); write.clearError(); setEditing(false); }}>取消</PermissionButton></Space>}
          </FieldConfigScope>
        </PermissionGate>
      </BusinessRegistrationForm></div>
    </Card>
  );
}
