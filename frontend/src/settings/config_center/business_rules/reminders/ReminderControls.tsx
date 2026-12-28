import { Form, Switch } from "antd";
import type { ReactNode } from "react";
import { HelpHint } from "@/shared/ui/HelpHint";
import { latestOptions, type BusinessReminderConfig, type ReminderGroup } from "./businessReminderConfig";

export function RuleLabel({ icon, label, hint }: { icon: ReactNode; label: string; hint?: string }) {
  return <span className="reminder-rule-label">
    <span className="reminder-rule-icon" aria-hidden>{icon}</span>
    {hint ? <HelpHint label={label} text={label}>{hint}</HelpHint> : <span>{label}</span>}
  </span>;
}

/** 隐藏最新消息后暂停置顶，保留原偏好。表格里共用列头，库存页在开关旁显示标签。 */
export function LatestSwitches({ group, label }: { group: ReminderGroup; label: string }) {
  const form = Form.useFormInstance<BusinessReminderConfig>();
  return <Form.Item shouldUpdate noStyle>{() => {
    const current = form.getFieldValue(["latest", group]) ?? [];
    return <>{latestOptions.map(({ value, label: option }) => {
      const inactive = value === "pinned" && !current.includes("visible");
      const hint = inactive ? "先开启显示在最新消息，原置顶偏好会保留" : undefined;
      const control = <Switch aria-label={label + option} disabled={inactive || undefined}
        checked={!inactive && current.includes(value)} checkedChildren="开启" unCheckedChildren={inactive ? "未显示" : "关闭"}
        onChange={checked => form.setFieldValue(["latest", group], checked ? [...current, value] : current.filter((item: string) => item !== value))} />;
      return group === "inventory"
        ? <span className="reminder-control" key={value} title={hint}>{option}{control}</span>
        : <td className="reminder-switch-cell" key={value} title={hint}>{control}</td>;
    })}</>;
  }}</Form.Item>;
}
