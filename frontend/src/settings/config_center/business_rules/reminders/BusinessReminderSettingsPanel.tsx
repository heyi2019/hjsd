import { useFormDraft } from "@/shared/forms/useFormDraft";
import { PageLoading } from "@/shared/ui/PageLoading";
import { HelpHint } from "@/shared/ui/HelpHint";
import { FieldConfigScope } from "@/shared/forms/configurable-field/context";
import { EditOutlined } from "@ant-design/icons";
import { Card, Checkbox, Form, Input, Space, Typography } from "antd";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { InventoryReminderRules } from "./InventoryReminderRules";
import { policyError, type NoticeKey } from "./notificationPolicies";
import { MessageReminderRules } from "./MessageReminderRules";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { optionSetsApi } from "../../../../shared/api/options.api";
import {
  buildBusinessReminderOptions,
  BUSINESS_REMINDER_CONFIG_CODE,
  DEFAULT_BUSINESS_REMINDER_CONFIG,
  parseBusinessReminderConfig,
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

type ReminderSection = "business-reminders" | "inventory-alerts" | "automation" | "interface-copy" | "audit-display";

export function BusinessReminderSettingsPanel({ section, navigate }: {
  section?: ReminderSection;
  navigate?: (key: string) => void;
} = {}) {
  const [form] = Form.useForm<BusinessReminderConfig>();
  const mobile = useH5Viewport();
  const [editing, setEditing] = useState(false);
  const write = useAsyncAction();
  const [modified, setModified] = useState(false);
  // 开关通过 setFieldValue 更新时不会触发 onValuesChange。
  const switchState = Form.useWatch((v: BusinessReminderConfig) =>
    JSON.stringify([v.profitNotificationsEnabled, v.latest, v.notificationRules, v.overdueInstallmentsEnabled, v.inventoryRepeatDays]), { form, preserve: true });

  const load = useCallback(async () => {
    const config = await optionSetsApi.get(BUSINESS_REMINDER_CONFIG_CODE);
    return { values: parseBusinessReminderConfig(config?.options), options: config.options ?? [] };
  }, []);
  const handleLoadError = useCallback(() => {
    form.setFieldsValue(DEFAULT_BUSINESS_REMINDER_CONFIG);
  }, [form]);
  const { data: loadedConfig, loading, error: loadError, reload } = useSettingsResource(load, { onError: handleLoadError });
  const switchesChanged = !!loadedConfig && switchState !== JSON.stringify([
    loadedConfig.values.profitNotificationsEnabled, loadedConfig.values.latest, loadedConfig.values.notificationRules,
    loadedConfig.values.overdueInstallmentsEnabled, loadedConfig.values.inventoryRepeatDays,
  ]);
  useFormDraft("提醒与界面配置", editing && (modified || switchesChanged));
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editing ? "reminders" : null, loading || write.pending, editor);
  const error = write.error ?? loadError;
  const needsReload = Boolean(loadError) || write.error?.code === "VERSION_CONFLICT";

  useLayoutEffect(() => {
    if (loadedConfig) { form.setFieldValue("notificationRules", loadedConfig.values.notificationRules); form.setFieldsValue(loadedConfig.values); setModified(false); }
  }, [form, loadedConfig]);

  const reloadSection = useCallback(async () => {
    write.clearError();
    await reload();
  }, [reload, write.clearError]);

  const save = async (values: BusinessReminderConfig) => {
    if (!editing || !loadedConfig || loading || needsReload) return;
    await write.run(async () => {
      const notificationRules = form.getFieldValue("notificationRules") ?? {};
      for (const kind of Object.keys(notificationRules) as NoticeKey[]) {
        const problem = policyError(kind, notificationRules[kind]);
        if (problem) throw new Error(problem);
      }
      await optionSetsApi.update(BUSINESS_REMINDER_CONFIG_CODE, {
        options: buildBusinessReminderOptions({ ...DEFAULT_BUSINESS_REMINDER_CONFIG, ...loadedConfig.values, ...values,
          notificationRules, profitStartDate: loadedConfig.values.profitStartDate,
          latest: { ...loadedConfig.values.latest, ...form.getFieldValue("latest") } }),
        expected_options: loadedConfig.options,
      });
      appMessage.success("业务提醒配置已保存");
      await reload();
      setEditing(false);
    });
  };

  const title = !section || section === "business-reminders" ? "消息通知设置"
    : SETTINGS_ITEMS.find(item => item.key === section)?.label;
  return (
    <Card className="glass business-reminder-settings ui-list-card--summary ui-card-heading-gap-14" title={<h3 className="ui-card-heading">{title}</h3>}
      extra={!editing && <PermissionButton permission="option-set.reminders" id={triggerId("reminders")} type="primary"
        icon={<EditOutlined aria-hidden />} disabled={loading || !loadedConfig || Boolean(error)}
        onClick={() => { setModified(false); setEditing(true); }}>编辑</PermissionButton>}>
      {!loadedConfig && loading && <PageLoading message="正在加载提醒配置…" />}
      <ErrorBanner error={error} onRetry={needsReload ? reloadSection : undefined} retrying={loading} />
      {!editing && loadedConfig && !loading && !error && <PermissionGate permission="option-set.reminders">
        <ReminderConfigTools saved={loadedConfig.values} apply={next => {
          form.setFieldValue("notificationRules", next.notificationRules);
          form.setFieldsValue(next);
          setModified(true);
          setEditing(true);
        }} />
      </PermissionGate>}
      <div ref={editor} hidden={!loadedConfig && loading}><BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelWrap
        labelCol={{ flex: "90px" }}
        wrapperCol={{ flex: "auto" }} form={form} onFinish={save} onValuesChange={() => setModified(true)}
        onFinishFailed={({ errorFields }) => {
          if (section && errorFields.length) navigate?.(String(errorFields[0].name[0]).startsWith("inventory") ? "inventory-alerts" : "business-reminders");
        }} initialValues={DEFAULT_BUSINESS_REMINDER_CONFIG} disabled={!editing || loading || write.pending || needsReload}>
        <PermissionGate permission="option-set.reminders">
          <FieldConfigScope scope="SYSREMIND" active={true}>
            <div hidden={!!section && section !== "business-reminders"}>
              {section === "business-reminders" && editing && (modified || switchesChanged) &&
                <div role="status">配置有未保存的修改</div>}
              <MessageReminderRules />
            </div>
            <div hidden={!!section && section !== "inventory-alerts"}>
              {section === "inventory-alerts" && <Form.Item noStyle shouldUpdate>
                {({ getFieldValue: field }) => {
                  const green = field("inventoryAgeGreenMax");
                  const yellow = field("inventoryAgeYellowMax");
                  return green != null && yellow != null && green >= yellow
                    ? <div role="alert">预警区间无效，黄色上限须高于绿色上限。</div>
                    : <div role="status">默认库存提醒{field("inventoryAgingDays") ? `阈值为 ${field("inventoryAgingDays")} 天` : "已关闭"}，单独设置的业务按各自天数提醒。</div>;
                }}
              </Form.Item>}
              <InventoryReminderRules editing={editing} />
            </div>
            <div hidden={!!section && section !== "interface-copy"}>
              {section === "interface-copy" && <Form.Item noStyle shouldUpdate>
                {({ getFieldValue: field }) => <Typography.Paragraph role="status">
                  消息预览「{field("inboxTitle")?.trim() || "我的消息"}」 · {field("inboxEmpty")?.trim() || "暂无消息"}
                  <br />审计标题预览「{field("auditTitle")?.trim() || "审计记录"}」
                </Typography.Paragraph>}
              </Form.Item>}
              <Form.Item label="界面文案" extra="留空恢复默认文案。">
                <Space wrap>
                  <Form.Item name="inboxTitle" label="消息标题"><Input aria-label="消息标题" allowClear showCount maxLength={12} placeholder="我的消息" /></Form.Item>
                  <Form.Item name="inboxEmpty" label="消息为空时"><Input aria-label="消息为空时" allowClear showCount maxLength={40} placeholder="暂无消息" /></Form.Item>
                  <Form.Item name="auditTitle" label="审计列表标题"><Input aria-label="审计列表标题" allowClear showCount maxLength={12} placeholder="审计记录" /></Form.Item>
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "audit-display"}>
              {section === "audit-display" && <Form.Item noStyle shouldUpdate>
                {({ getFieldValue: field }) => {
                  const visible = [
                    field("auditActionCode") && "动作编码",
                    field("auditEntityCode") && "对象类型编码",
                    field("auditAutoCount") && "自动已读条数",
                  ].filter(Boolean);
                  return <div role="status">{visible.length ? `附加显示：${visible.join("、")}` : "仅显示基础信息"}，原始记录保持不变。</div>;
                }}
              </Form.Item>}
              <Form.Item label={<><HelpHint label="操作日志" text="操作日志">仅调整审计列表的显示内容，原始记录保持不变。</HelpHint></>}>
                <Space wrap>
                  <Form.Item name="auditActionCode" valuePropName="checked" noStyle><Checkbox>显示动作编码</Checkbox></Form.Item>
                  <Form.Item name="auditEntityCode" valuePropName="checked" noStyle><Checkbox>显示对象类型编码</Checkbox></Form.Item>
                  <Form.Item name="auditAutoCount" valuePropName="checked" noStyle><Checkbox>显示自动已读条数</Checkbox></Form.Item>
                </Space>
              </Form.Item>
            </div>
            <div hidden={!!section && section !== "automation"}>
              {section === "automation" && <Form.Item noStyle shouldUpdate>
                {({ getFieldValue: field }) => <div role="status">自动已读已启用 {[
                  field("autoReadInventory"), field("autoReadInstallment"), field("autoReadDeposit"),
                ].filter(Boolean).length} / 3 项，原消息保留。</div>}
              </Form.Item>}
              <Form.Item label={<><HelpHint label="自动化规则" text="自动化规则">原消息保留，执行结果可在审计记录中查看。</HelpHint></>} extra="工作台同步时，自动将本人仍可见的对应提醒标为已读，包括此前已完成的事项。">
                <Space wrap>
                  <Form.Item name="autoReadInventory" valuePropName="checked" noStyle><Checkbox>库存出库后</Checkbox></Form.Item>
                  <Form.Item name="autoReadInstallment" valuePropName="checked" noStyle><Checkbox>分期当期结清后（含减免）</Checkbox></Form.Item>
                  <Form.Item name="autoReadDeposit" valuePropName="checked" noStyle><Checkbox>押金余额归零后</Checkbox></Form.Item>
                </Space>
              </Form.Item>
            </div>
            {editing && <Space className="reminder-save-actions"><PermissionButton permission="option-set.reminders" type="primary" htmlType="submit" loading={write.pending}>保存配置</PermissionButton><PermissionButton permission="option-set.reminders" disabled={write.pending} onClick={() => { form.setFieldValue("notificationRules", loadedConfig!.values.notificationRules); form.setFieldsValue(loadedConfig!.values); write.clearError(); setEditing(false); }}>取消</PermissionButton></Space>}
          </FieldConfigScope>
        </PermissionGate>
      </BusinessRegistrationForm></div>
    </Card>
  );
}
