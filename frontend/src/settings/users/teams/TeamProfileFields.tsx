import { StringDateField } from "@/shared/ui/DateField";
import { Form, Input, InputNumber } from "antd";
import { Select } from "@/shared/ui";

export const teamTypes = { SELF: "自营", DEMO: "演示", TRIAL: "试用", PAID: "正式" };

export function TeamProfileFields() {
  return <>
    <Form.Item name="team_type" label="团队类型">
      <Select placeholder="自营" options={Object.entries(teamTypes).map(([value, label]) => ({ value, label }))} />
    </Form.Item>
    <Form.Item name="contact_name" label="负责人">
      <Input maxLength={64} placeholder="负责人姓名" />
    </Form.Item>
    <Form.Item name="contact_phone" label="联系电话" rules={[{ pattern: /^[0-9+() -]+$/, message: "请填写有效联系电话" }]}>
      <Input type="tel" maxLength={32} placeholder="手机号或座机" />
    </Form.Item>
    <Form.Item name="member_limit" label="人数上限">
      <InputNumber min={1} max={1000000} precision={0} placeholder="不限" className="ui-control-width-100" />
    </Form.Item>
    <Form.Item name="expires_on" label="有效期至" extra="留空永久有效，仅登记期限">
      <StringDateField />
    </Form.Item>
  </>;
}

export function teamPayload(values: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === "string" ? value.trim() || null : value]));
}
