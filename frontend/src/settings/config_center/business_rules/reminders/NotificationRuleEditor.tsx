import { Form, Input, InputNumber, Switch } from "antd";
import { useCallback } from "react";
import { rolesApi } from "@/shared/api/roles.api";
import { employeesApi } from "@/shared/api/org.api";
import { Select, ErrorBanner } from "@/shared/ui";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { notices, repeatable, supportsOwner, variables, type NoticeKey, type NoticePolicy } from "./notificationPolicies";
import type { BusinessReminderConfig } from "./businessReminderConfig";

function RecipientList({ mode, rule, update }: { mode: "roles" | "users"; rule: NoticePolicy; update: (next: NoticePolicy) => void }) {
  const load = useCallback(async () => mode === "roles"
    ? (await rolesApi.list()).filter(r => r.is_active !== false).map(r => ({ label: r.name, value: r.code }))
    : (await employeesApi.list()).filter(u => u.is_active).map(u => ({ label: u.display_name, value: u.id })), [mode]);
  const { data, loading, error, reload } = useSettingsResource(load);
  return <>
    <Select aria-label={mode === "roles" ? "接收角色" : "接收人员"} mode="multiple" showSearch optionFilterProp="label"
      loading={loading} options={data ?? []} value={rule[mode] ?? []} placeholder="请选择" onChange={items => update({ [mode]: items })} />
    <ErrorBanner error={error} onRetry={reload} />
  </>;
}

export function NotificationRuleEditor({ kind, rule, update }: {
  kind: NoticeKey; rule: NoticePolicy; update: (next: NoticePolicy) => void;
}) {
  const form = Form.useFormInstance<BusinessReminderConfig>();
  const [label, trigger, audience] = notices[kind];
  const fields: Record<string, string> = { 编号: kind.startsWith("profit_") ? "HS0001" : "1001",
    标题: label, 原文: trigger + "，请查看详情。", 日期: "2027-01-01" };
  const render = (value: string) => value.replace(variables, (_, token) => fields[token]);
  return <section className="notice-editor" aria-label={label + "规则"}>
    <div className="notice-editor-fields">
      <div><strong>接收范围</strong>
        <Select aria-label={label + "接收范围"} value={rule.audience ?? "default"} options={[
          { label: audience, value: "default" },
          ...(supportsOwner.has(kind) ? [{ label: kind === "deposit" ? "押金登记人" : "订单负责人", value: "owner" }] : []),
          ...(["inventory", "due", "overdue"].includes(kind) ? [{ label: kind === "inventory" ? "业务操作人" : "售出操作人", value: "operator" }] : []),
          { label: "指定角色", value: "roles" }, { label: "指定人员", value: "users" },
        ]} onChange={value => update({ audience: value, users: undefined, roles: undefined })} />
        {(rule.audience === "roles" || rule.audience === "users") &&
          <RecipientList mode={rule.audience} rule={rule} update={update} />}
        <span className="muted">指定名单只在原接收范围和当前权限内生效。</span>
      </div>
      <div><strong>提醒频率</strong>
        {repeatable.has(kind) ? <Form.Item noStyle shouldUpdate>{() => {
          const inventory = kind === "inventory";
          const days = inventory ? form.getFieldValue("inventoryRepeatDays") : rule.repeat;
          const change = (n: number) => {
            if (inventory) form.setFieldValue("inventoryRepeatDays", n || null);
            update(inventory ? {} : { repeat: n });
          };
          return <>
            <Select aria-label={label + "提醒频率"} value={!days ? 0 : days === 1 ? 1 : 2} options={[
              { value: 0, label: "仅提醒一次" }, { value: 1, label: "每天提醒" }, { value: 2, label: "每隔 N 天" },
            ]} onChange={change} />
            {days > 1 && <InputNumber aria-label={label + "间隔天数"} min={2} max={365} precision={0} value={days}
              suffix="天" onChange={n => { if (n != null) change(n); }} />}
            <span className="muted">已读后满指定天数且事项未完成，工作台同步时再次提醒。未读不重复。</span>
          </>;
        }}</Form.Item> : <span>每次业务变更提醒一次</span>}
        {kind === "profit_pending" && <label className="reminder-control">分润完成后自动已读
          <Switch aria-label="分润完成后自动已读" checked={!!rule.autoRead} onChange={autoRead => update({ autoRead })} /></label>}
      </div>
      <div><strong>消息标题</strong>
        <Input aria-label={label + "消息标题"} maxLength={64} allowClear value={rule.title ?? ""} placeholder="沿用系统标题"
          onChange={event => update({ title: event.target.value })} />
        <span className="muted">可用变量　{"{编号} {标题} {原文} {日期}"}</span>
      </div>
      <div><strong>消息正文</strong>
        <Input aria-label={label + "消息正文"} maxLength={400} allowClear value={rule.body ?? ""} placeholder="沿用系统正文"
          onChange={event => update({ body: event.target.value })} />
        <span className="muted">编号取消息关联的业务编号或记录 ID。留空使用默认文案。</span>
      </div>
    </div>
    <div className="notice-preview" aria-live="polite"><strong>示例预览　{render(rule.title || fields.标题)}</strong>
      <div>{render(rule.body || fields.原文)}</div></div>
  </section>;
}
